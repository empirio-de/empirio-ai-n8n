// Invitation → Create as the node's one custom operation: Input Items become one request per survey
// (per 10,000 entries) instead of one request per item; the other two modes keep one per item.
import {
	NodeApiError,
	NodeOperationError,
	type IDataObject,
	type IExecuteFunctions,
	type IGetNodeParameterOptions,
	type IN8nHttpFullResponse,
	type INodeExecutionData,
	type IPairedItemData,
} from 'n8n-workflow';

import { credentialTypeFor } from '../shared/constants';
import { readChoice } from '../shared/parameters';
import { restBaseUrl, unwrapEnvelope } from '../shared/transport';
import { apiRefusal } from './ApiErrors';
import { idempotencyKeyFor, type IdempotencyContext } from './Idempotency';
import {
	createdInvitationItems,
	inviteEntryFromItem,
	invitationCreateBody,
	MAX_INVITATIONS,
	readCreateFrom,
} from './Invitations';
import { checkSurveyIdParameter } from './SurveyBody';

/**
 * Why a custom operation: n8n's `RoutingNode` sends one request per input item,
 * so 200 sheet rows through Create From → Input Items would be 200 writes
 * against a budget of 20 a minute. `customOperations` is n8n's way for a
 * declarative node to run one operation programmatically; `WorkflowExecute`
 * calls it instead of the routing. An AI tool call still runs the routing on
 * `InvitationDescription.ts` — one item per call — so both paths build their
 * bodies with `invitationCreateBody` and their items with
 * `createdInvitationItems`.
 */

/** One item of the custom operation as the helpers that read parameters expect it. */
function itemContext(context: IExecuteFunctions, itemIndex: number): IdempotencyContext {
	return {
		getNode: () => context.getNode(),
		getNodeParameter: (name, fallback, options) =>
			context.getNodeParameter(name, itemIndex, fallback, options as IGetNodeParameterOptions | undefined),
		getExecutionId: () => context.getExecutionId(),
		getItemIndex: () => itemIndex,
		getWorkflowDataProxy: (index) => context.getWorkflowDataProxy(index),
	};
}

/** One request: its survey, body, the input items it stands for and the item its key is derived at. */
interface CreateRequest {
	surveyId: string;
	body: IDataObject;
	items: number[];
	/** Input Items: the input item of each entry, to pair each created invitation with it. */
	entryItems?: number[];
	keyItem: number;
}

function surveyIdOf(context: IExecuteFunctions, itemIndex: number): string {
	checkSurveyIdParameter(itemContext(context, itemIndex));
	return String(context.getNodeParameter('surveyId', itemIndex, '', { extractValue: true })).trim();
}

/**
 * Pair a created invitation with the input item its entry came from: by
 * email address (stored in lower case), else by label. The API skips an entry
 * whose email or label already exists, so the first entry carrying it is the
 * one that created the invitation.
 */
function pairByEntry(request: CreateRequest): (invite: IDataObject) => IPairedItemData[] {
	const byEmail = new Map<string, number>();
	const byLabel = new Map<string, number>();
	const entries = (request.body.invites ?? []) as IDataObject[];
	entries.forEach((entry, position) => {
		const item = request.entryItems?.[position];
		if (item === undefined) return;
		if (typeof entry.email === 'string' && !byEmail.has(entry.email.toLowerCase()))
			byEmail.set(entry.email.toLowerCase(), item);
		if (typeof entry.label === 'string' && !byLabel.has(entry.label)) byLabel.set(entry.label, item);
	});
	const all = request.items.map((item) => ({ item }));
	return (invite) => {
		const item =
			typeof invite.email === 'string'
				? byEmail.get(invite.email.toLowerCase())
				: typeof invite.label === 'string'
					? byLabel.get(invite.label)
					: undefined;
		return item === undefined ? all : [{ item }];
	};
}

async function send(
	context: IExecuteFunctions,
	credentialType: string,
	baseUrl: string,
	request: CreateRequest,
	idempotencyKey: string,
): Promise<IDataObject> {
	const response = (await context.helpers.httpRequestWithAuthentication.call(context, credentialType, {
		method: 'POST',
		url: `${baseUrl}/surveys/${request.surveyId}/invites`,
		headers: {
			Accept: 'application/json',
			'Content-Type': 'application/json',
			'X-Empirio-Client': 'n8n',
			'Idempotency-Key': idempotencyKey,
		},
		body: request.body,
		json: true,
		returnFullResponse: true,
		// A 401 still throws, so n8n can refresh an OAuth2 token and retry.
		ignoreHttpStatusErrors: { ignore: true, except: [401] },
	})) as IN8nHttpFullResponse;
	const status = Number(response.statusCode ?? 200);
	if (status >= 400) throw apiRefusal(context.getNode(), status, response.body);
	return unwrapEnvelope(response.body);
}

function errorItem(error: unknown, items: number[]): INodeExecutionData {
	return {
		json: { error: error instanceof Error ? error.message : String(error) },
		pairedItem: items.map((item) => ({ item })),
	};
}

/** Attach the failing input item to an error, the way n8n reports item errors. */
function forItem(context: IExecuteFunctions, error: unknown, itemIndex: number): Error {
	if (error instanceof NodeOperationError || error instanceof NodeApiError) {
		error.context.itemIndex = itemIndex;
		return error;
	}
	return new NodeOperationError(context.getNode(), error as Error, { itemIndex });
}

/**
 * Input Items: one entry per input item, grouped by survey (the Survey field may
 * differ per item) and cut at the platform maximum per request.
 */
function batchRequests(
	context: IExecuteFunctions,
	itemCount: number,
	refused: INodeExecutionData[],
): CreateRequest[] {
	const bySurvey = new Map<string, Array<{ item: number; entry: IDataObject }>>();
	for (let item = 0; item < itemCount; item++) {
		try {
			const surveyId = surveyIdOf(context, item);
			const entry = inviteEntryFromItem(itemContext(context, item), item + 1);
			bySurvey.set(surveyId, [...(bySurvey.get(surveyId) ?? []), { item, entry }]);
		} catch (error) {
			if (!context.continueOnFail()) throw forItem(context, error, item);
			refused.push(errorItem(error, [item]));
		}
	}

	const requests: CreateRequest[] = [];
	for (const [surveyId, entries] of bySurvey) {
		for (let start = 0; start < entries.length; start += MAX_INVITATIONS) {
			const chunk = entries.slice(start, start + MAX_INVITATIONS);
			const items = chunk.map(({ item }) => item);
			requests.push({
				surveyId,
				body: { invites: chunk.map(({ entry }) => entry) },
				items,
				entryItems: items,
				keyItem: items[0],
			});
		}
	}
	return requests;
}

/** The items of one answer, each paired with the input item it came from. */
function answerItems(context: IExecuteFunctions, request: CreateRequest, data: IDataObject): INodeExecutionData[] {
	const all = request.items.map((item) => ({ item }));
	const pairOf = request.entryItems ? pairByEntry(request) : () => all;
	// The summary-only item of an answer without new invitations stands for every item sent.
	return createdInvitationItems(context.getNode(), data).map((json) => ({
		json,
		pairedItem: 'id' in json ? pairOf(json) : all,
	}));
}

/** `customOperations.invitation.create`: see the note at the top of this file. */
export async function createInvitations(this: IExecuteFunctions): Promise<INodeExecutionData[][]> {
	const itemCount = this.getInputData().length;
	const first = itemContext(this, 0);
	const credentialType = credentialTypeFor(
		readChoice(first, 'authentication', 'Authentication', ['apiKey', 'oAuth2', 'oAuth2Auto'] as const, 'apiKey'),
	);
	const baseUrl = restBaseUrl(await this.getCredentials(credentialType));
	const output: INodeExecutionData[] = [];

	if (readCreateFrom(first) !== 'items') {
		// Entries and Numbered Codes describe a whole request per item, as routed.
		for (let item = 0; item < itemCount; item++) {
			try {
				const request: CreateRequest = {
					surveyId: surveyIdOf(this, item),
					body: invitationCreateBody(itemContext(this, item), item + 1),
					items: [item],
					keyItem: item,
				};
				const key = idempotencyKeyFor(itemContext(this, item));
				output.push(...answerItems(this, request, await send(this, credentialType, baseUrl, request, key)));
			} catch (error) {
				if (!this.continueOnFail()) throw forItem(this, error, item);
				output.push(errorItem(error, [item]));
			}
		}
		return [output];
	}

	// A key the author stored is the same at every item; a later chunk sharing it
	// gets its number appended, so two chunks never send one key.
	const uses = new Map<string, number>();
	for (const request of batchRequests(this, itemCount, output)) {
		try {
			let key = idempotencyKeyFor(itemContext(this, request.keyItem));
			const use = (uses.get(key) ?? 0) + 1;
			uses.set(key, use);
			if (use > 1) key = `${key}-${use}`;
			output.push(...answerItems(this, request, await send(this, credentialType, baseUrl, request, key)));
		} catch (error) {
			if (!this.continueOnFail()) throw forItem(this, error, request.keyItem);
			output.push(errorItem(error, request.items));
		}
	}
	return [output];
}
