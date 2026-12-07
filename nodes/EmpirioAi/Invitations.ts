// Invitations: the request bodies of Create and Update, the Create and Get Many items, and the
// invitation dropdown.
import {
	NodeOperationError,
	type IDataObject,
	type IExecuteSingleFunctions,
	type IHttpRequestOptions,
	type ILoadOptionsFunctions,
	type INode,
	type INodeExecutionData,
	type INodePropertyOptions,
	type PostReceiveAction,
	type PreSendAction,
} from 'n8n-workflow';

import { describeValue, readChoice, type ParameterContext } from '../shared/parameters';
import { empirioApiRequest, toSurveyId } from '../shared/transport';

/** A survey holds at most this many invitations; one request adds at most as many. */
export const MAX_INVITATIONS = 10000;
export const MAX_LABEL_LENGTH = 200;
export const MAX_LABEL_PREFIX_LENGTH = 180;

/** The Create From choices: rows typed into the node, numbered codes, or one entry per input item. */
export const CREATE_FROM = ['entries', 'count', 'items'] as const;
export type CreateFrom = (typeof CREATE_FROM)[number];

const text = (value: unknown): string =>
	typeof value === 'string' || typeof value === 'number' ? String(value).trim() : '';

function tooLong(context: ParameterContext, field: string, length: number, max: number) {
	return new NodeOperationError(context.getNode(), `${field} is too long`, {
		message: `"${field}" has ${length} characters, at most ${max} fit`,
	});
}

export function readCreateFrom(context: ParameterContext): CreateFrom {
	return readChoice(context, 'createFrom', 'Create From', CREATE_FROM, 'entries');
}

/** One `invites` entry: an email address, a label or both, trimmed, without empty keys. */
function inviteEntry(context: ParameterContext, rawEmail: unknown, rawLabel: unknown, name: string): IDataObject {
	const email = text(rawEmail);
	const label = text(rawLabel);
	if (!email && !label) {
		throw new NodeOperationError(context.getNode(), 'Invitation without email or label', {
			message: `${name} needs an email address, a label or both`,
			description: `Both fields are empty${rawEmail === '' && rawLabel === '' ? '' : `, or their expressions produced ${describeValue(rawEmail)} and ${describeValue(rawLabel)}`}. Fill one of them.`,
		});
	}
	if (label.length > MAX_LABEL_LENGTH) throw tooLong(context, `Label of ${name.toLowerCase()}`, label.length, MAX_LABEL_LENGTH);
	return { ...(email ? { email } : {}), ...(label ? { label } : {}) };
}

/** Create From → Input Items: the entry the current item's Email and Label make. */
export function inviteEntryFromItem(context: ParameterContext, itemNumber: number): IDataObject {
	return inviteEntry(
		context,
		context.getNodeParameter('email', ''),
		context.getNodeParameter('label', ''),
		`The invitation of input item ${itemNumber}`,
	);
}

/** Create From → Numbered Codes: `count`, and `label_prefix` unless it is left empty. */
function numberedCodesBody(context: ParameterContext): IDataObject {
	const raw = context.getNodeParameter('count', 10) as unknown;
	const count = typeof raw === 'string' && raw.trim() !== '' ? Number(raw) : raw;
	if (typeof count !== 'number' || !Number.isInteger(count) || count < 1 || count > MAX_INVITATIONS) {
		throw new NodeOperationError(context.getNode(), 'Invalid Count', {
			message: `"Count" has to be a whole number from 1 to ${MAX_INVITATIONS.toLocaleString('en-US')}, not ${describeValue(raw)}`,
		});
	}
	const prefix = text(context.getNodeParameter('labelPrefix', ''));
	if (prefix.length > MAX_LABEL_PREFIX_LENGTH) throw tooLong(context, 'Label Prefix', prefix.length, MAX_LABEL_PREFIX_LENGTH);
	return { count, ...(prefix ? { label_prefix: prefix } : {}) };
}

/**
 * The body of one Invitation → Create request for the current item: the
 * Invitations rows as `invites`, `count` with `label_prefix`, or, for Input
 * Items, the one entry this item makes. The custom operation in
 * `InvitationCreate.ts` collects the Input Items entries of every item into one
 * request instead; this per-item form is what an AI tool call sends.
 */
export function invitationCreateBody(context: ParameterContext, itemNumber = 1): IDataObject {
	const source = readCreateFrom(context);
	if (source === 'count') return numberedCodesBody(context);
	if (source === 'items') return { invites: [inviteEntryFromItem(context, itemNumber)] };

	const collection = (context.getNodeParameter('invites', {}) ?? {}) as IDataObject;
	const rows = Array.isArray(collection.invite) ? (collection.invite as IDataObject[]) : [];
	if (rows.length === 0) {
		throw new NodeOperationError(context.getNode(), 'No invitations to create', {
			message: 'Add at least one invitation under "Invitations"',
			description: 'Each invitation needs an email address, a label or both. Choose "Numbered Codes" under Create From to create codes without entering them, or "Input Items" to take them from the incoming items.',
		});
	}
	if (rows.length > MAX_INVITATIONS) {
		throw new NodeOperationError(context.getNode(), 'Too many invitations', {
			message: `One request adds at most ${MAX_INVITATIONS.toLocaleString('en-US')} invitations, this one has ${rows.length}`,
		});
	}
	return {
		invites: rows.map((row, index) => inviteEntry(context, row.email, row.label, `Invitation ${index + 1}`)),
	};
}

/** Invitation → Create as a request routed per item (the AI tool path). */
export const setInvitationsIntoBody: PreSendAction = async function (
	this: IExecuteSingleFunctions,
	requestOptions: IHttpRequestOptions,
): Promise<IHttpRequestOptions> {
	requestOptions.body = {
		...((requestOptions.body as IDataObject) ?? {}),
		...invitationCreateBody(this),
	};
	return requestOptions;
};

/**
 * The items of one Invitation → Create answer: one per created invitation,
 * each with the request's `summary` and `invite_only_published`, or a single
 * item with just those two when every entry was skipped, so the workflow goes on.
 */
export function createdInvitationItems(node: INode, data: unknown): IDataObject[] {
	const answer = (data ?? {}) as IDataObject;
	const { invites, summary, invite_only_published: inviteOnlyPublished } = answer;
	if (
		!Array.isArray(invites) ||
		typeof summary !== 'object' ||
		summary === null ||
		typeof inviteOnlyPublished !== 'boolean'
	) {
		throw new NodeOperationError(node, 'empirio.ai returned no invitation result');
	}
	const shared = { summary, invite_only_published: inviteOnlyPublished };
	if (invites.length === 0) return [shared];
	return (invites as IDataObject[]).map((invite) => ({ ...invite, ...shared }));
}

/** Invitation → Create routed per item: the answer as {@link createdInvitationItems}. */
export const splitCreatedInvitations: PostReceiveAction = async function (
	this: IExecuteSingleFunctions,
	items: INodeExecutionData[],
): Promise<INodeExecutionData[]> {
	return items.flatMap((item) =>
		createdInvitationItems(this.getNode(), (item.json as IDataObject).data).map((json) => ({ json })),
	);
};

/**
 * Invitation → Update: a new label or its removal, Active and Renew Code. Needs
 * something to change; a label and its removal together are refused.
 */
export const setInvitationChangesIntoBody: PreSendAction = async function (
	this: IExecuteSingleFunctions,
	requestOptions: IHttpRequestOptions,
): Promise<IHttpRequestOptions> {
	const fields = (this.getNodeParameter('invitationUpdateFields', {}) ?? {}) as IDataObject;
	const body: IDataObject = { ...((requestOptions.body as IDataObject) ?? {}) };
	const label = text(fields.label);

	if (fields.removeLabel === true && label) {
		throw new NodeOperationError(this.getNode(), 'Label and its removal together', {
			message: 'Set a new label or remove the label, not both',
		});
	}
	if (label.length > MAX_LABEL_LENGTH) throw tooLong(this, 'Label', label.length, MAX_LABEL_LENGTH);
	if (fields.removeLabel === true) body.label = null;
	else if (label) body.label = label;

	if (fields.isActive !== undefined) {
		if (typeof fields.isActive !== 'boolean') {
			throw new NodeOperationError(this.getNode(), 'Active is neither on nor off', {
				message: `"Active" has to be on or off, not ${describeValue(fields.isActive)}`,
			});
		}
		body.is_active = fields.isActive;
	}

	if (fields.renewCode === true) {
		if (body.is_active === false) {
			throw new NodeOperationError(this.getNode(), 'Renew Code and Active off together', {
				message: 'Renew Code makes the invitation usable, so it cannot be combined with Active turned off',
			});
		}
		body.renew_code = true;
	}

	if (!('label' in body) && !('is_active' in body) && !('renew_code' in body)) {
		throw new NodeOperationError(this.getNode(), 'Nothing to change', {
			message: 'Add a new label, Remove Label, Active or Renew Code under Update Fields',
		});
	}
	requestOptions.body = body;
	return requestOptions;
};

interface InvitationSummary {
	id?: string;
	email?: string | null;
	label?: string | null;
	status?: string;
}

/**
 * Invitation → Get Many: one item per invitation, each carrying the list's
 * `invite_only_published`, so every item shows whether its code is in force.
 */
export const splitInvitationList: PostReceiveAction = async function (
	this: IExecuteSingleFunctions,
	items: INodeExecutionData[],
): Promise<INodeExecutionData[]> {
	return items.flatMap((item) => {
		const data = (item.json as IDataObject).data as IDataObject | undefined;
		if (!Array.isArray(data?.invites) || typeof data.invite_only_published !== 'boolean') {
			throw new NodeOperationError(this.getNode(), 'empirio.ai returned no invitation list');
		}
		const inviteOnlyPublished = data.invite_only_published;
		return (data.invites as IDataObject[]).map((invite) => ({
			json: { ...invite, invite_only_published: inviteOnlyPublished },
		}));
	});
};

/** Every invitation of the selected survey, newest first: "Label · email (status)". */
export async function getInvitations(this: ILoadOptionsFunctions): Promise<INodePropertyOptions[]> {
	const surveyId = toSurveyId(this, this.getCurrentNodeParameter('surveyId', { extractValue: true }));
	const response = await empirioApiRequest.call(this, 'GET', `/surveys/${surveyId}/invites`);
	const invites = (Array.isArray(response.invites) ? response.invites : []) as InvitationSummary[];
	return invites
		.filter((invite) => typeof invite?.id === 'string' && invite.id.length > 0)
		.map((invite) => {
			const name = [invite.label, invite.email].filter((part) => typeof part === 'string' && part).join(' · ');
			return {
				name: `${name || invite.id} (${invite.status ?? 'pending'})`,
				value: invite.id!,
			};
		});
}
