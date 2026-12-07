import type { IDataObject, IHttpRequestOptions } from 'n8n-workflow';
import { describe, expect, it } from 'vitest';

import { EmpirioAi } from '../nodes/EmpirioAi/EmpirioAi.node';
import { createInvitations } from '../nodes/EmpirioAi/InvitationCreate';
import { findOperation, outputActions, publishedToolInputs, createMockContext  } from './helpers';
import {
	createdInvitationItems,
	setInvitationsIntoBody,
	splitCreatedInvitations,
} from '../nodes/EmpirioAi/Invitations';

const SURVEY_ID = '3f8d4b21-7a95-4c6e-89b1-2d5e7f1c9a34';
const OTHER_SURVEY = '9c1e7a52-4b3d-4f60-8a21-5d6e7f8a9b0c';
const NODE = { id: '0b8e5c1a-2d3f-4a6b-9c7d-8e9f0a1b2c3d', name: 'Invite', type: 'empirioAi' };

type Value = unknown | ((item: number) => unknown);

interface ExecuteOptions {
	items: number;
	parameters: Record<string, Value>;
	/** Answer one request; defaults to every entry created, nothing skipped. */
	respond?: (request: IHttpRequestOptions) => { statusCode: number; body: unknown };
	continueOnFail?: boolean;
}

/** An `IExecuteFunctions` for the custom operation, recording every request. */
function executeContext(options: ExecuteOptions) {
	const requests: IHttpRequestOptions[] = [];
	const credentialTypes: string[] = [];
	const respond =
		options.respond ??
		((request: IHttpRequestOptions) => {
			const invites = ((request.body as IDataObject).invites ?? []) as IDataObject[];
			return {
				statusCode: 201,
				body: {
					ok: true,
					data: {
						invites: invites.map((entry, index) => ({
							id: `inv-${requests.length}-${index}`,
							email: typeof entry.email === 'string' ? entry.email.toLowerCase() : null,
							label: entry.label ?? null,
							code: 'ABCD',
						})),
						summary: { created_count: invites.length, duplicate_count: 0, invalid_count: 0 },
						invite_only_published: true,
					},
				},
			};
		});
	const value = (name: string, item: number, fallback?: unknown) => {
		if (!(name in options.parameters)) return fallback;
		const entry = options.parameters[name];
		return typeof entry === 'function' ? (entry as (item: number) => unknown)(item) : entry;
	};
	const context = {
		getInputData: () => Array.from({ length: options.items }, () => ({ json: {} })),
		getNode: () => NODE,
		getExecutionId: () => '4711',
		getWorkflowDataProxy: () => ({ $runIndex: 0 }),
		getNodeParameter: (
			name: string,
			item: number,
			fallback?: unknown,
			parameterOptions?: { extractValue?: boolean; rawExpressions?: boolean },
		) => {
			const resolved = value(name, item, fallback);
			if (name === 'surveyId' && parameterOptions?.extractValue && typeof resolved === 'object') {
				return (resolved as IDataObject).value;
			}
			return resolved;
		},
		getCredentials: async () => ({ baseUrl: 'https://platform.example/rest/v1/' }),
		continueOnFail: () => options.continueOnFail === true,
		helpers: {
			httpRequestWithAuthentication: async (type: string, request: IHttpRequestOptions) => {
				credentialTypes.push(type);
				const answer = respond(request);
				requests.push(request);
				return { ...answer, headers: {} };
			},
		},
	};
	return { context, requests, credentialTypes };
}

const run = async (options: ExecuteOptions) => {
	const mock = executeContext(options);
	const [items] = await createInvitations.call(mock.context as never);
	return { ...mock, items };
};

const fromItems = (extra: Record<string, Value> = {}): Record<string, Value> => ({
	authentication: 'apiKey',
	surveyId: { __rl: true, mode: 'list', value: SURVEY_ID },
	createFrom: 'items',
	email: (item: number) => `Person${item}@Example.com`,
	label: (item: number) => `Row ${item + 1}`,
	idempotencyKey: '',
	...extra,
});

describe('Invitation → Create from Input Items, as a custom operation', () => {
	it('is registered for invitation:create, with the routing kept for the AI tool path', () => {
		const node = new EmpirioAi();
		expect(node.customOperations.invitation.create).toBe(createInvitations);
		expect(outputActions(findOperation(node.description.properties, 'invitation', 'create'))).toContain(
			splitCreatedInvitations,
		);
	});

	it('sends 200 items as one request and outputs one item per created invitation', async () => {
		const { requests, items, credentialTypes } = await run({ items: 200, parameters: fromItems() });

		expect(requests).toHaveLength(1);
		expect(credentialTypes).toEqual(['empirioAiApi']);
		expect(requests[0]).toMatchObject({
			method: 'POST',
			url: `https://platform.example/rest/v1/surveys/${SURVEY_ID}/invites`,
			ignoreHttpStatusErrors: { ignore: true, except: [401] },
		});
		const invites = (requests[0].body as IDataObject).invites as IDataObject[];
		expect(invites).toHaveLength(200);
		expect(invites[3]).toEqual({ email: 'Person3@Example.com', label: 'Row 4' });
		expect(requests[0].headers?.['Idempotency-Key']).toBe(`n8n-4711-${NODE.id}-0-0`);

		expect(items).toHaveLength(200);
		expect(items[3].json).toMatchObject({
			email: 'person3@example.com',
			label: 'Row 4',
			summary: { created_count: 200, duplicate_count: 0, invalid_count: 0 },
			invite_only_published: true,
		});
		// Each created invitation points back at its own input item.
		expect(items[3].pairedItem).toEqual([{ item: 3 }]);
	});

	it('cuts at 10,000 entries per request, each chunk with its own derived key', async () => {
		const { requests, items } = await run({ items: 10001, parameters: fromItems() });

		expect(requests.map((request) => ((request.body as IDataObject).invites as unknown[]).length)).toEqual([
			10000, 1,
		]);
		expect(requests.map((request) => request.headers?.['Idempotency-Key'])).toEqual([
			`n8n-4711-${NODE.id}-0-0`,
			`n8n-4711-${NODE.id}-0-10000`,
		]);
		expect(items).toHaveLength(10001);
	});

	it('numbers a stored key per chunk, so two chunks never send one key', async () => {
		const { requests } = await run({ items: 10001, parameters: fromItems({ idempotencyKey: 'list-7' }) });
		expect(requests.map((request) => request.headers?.['Idempotency-Key'])).toEqual(['list-7', 'list-7-2']);
	});

	it('groups items by survey, one request each', async () => {
		const { requests } = await run({
			items: 4,
			parameters: fromItems({
				surveyId: (item: number) => ({ mode: 'id', value: item % 2 === 0 ? SURVEY_ID : OTHER_SURVEY }),
			}),
		});
		expect(requests.map((request) => request.url)).toEqual([
			`https://platform.example/rest/v1/surveys/${SURVEY_ID}/invites`,
			`https://platform.example/rest/v1/surveys/${OTHER_SURVEY}/invites`,
		]);
		expect(requests.map((request) => ((request.body as IDataObject).invites as IDataObject[]).map((entry) => entry.label))).toEqual([
			['Row 1', 'Row 3'],
			['Row 2', 'Row 4'],
		]);
	});

	it('still emits one summary item, for every input item, when all entries were skipped', async () => {
		const { items } = await run({
			items: 2,
			parameters: fromItems(),
			respond: () => ({
				statusCode: 201,
				body: {
					ok: true,
					data: { invites: [], summary: { created_count: 0, duplicate_count: 2, invalid_count: 0 }, invite_only_published: false },
				},
			}),
		});
		expect(items).toEqual([
			{
				json: { summary: { created_count: 0, duplicate_count: 2, invalid_count: 0 }, invite_only_published: false },
				pairedItem: [{ item: 0 }, { item: 1 }],
			},
		]);
	});

	it('refuses an item without email and label, naming the item, before anything is sent', async () => {
		const { context, requests } = executeContext({
			items: 3,
			parameters: fromItems({
				email: (item: number) => (item === 1 ? '' : `p${item}@example.com`),
				label: (item: number) => (item === 1 ? '  ' : ''),
			}),
		});
		await expect(createInvitations.call(context as never)).rejects.toThrow(/input item 2 needs an email/);
		expect(requests).toHaveLength(0);
	});

	it('with Continue On Fail, reports that item and creates the others', async () => {
		const { requests, items } = await run({
			items: 3,
			continueOnFail: true,
			parameters: fromItems({ email: (item: number) => (item === 1 ? '' : `p${item}@example.com`), label: '' }),
		});
		expect(requests).toHaveLength(1);
		expect(items[0]).toMatchObject({ json: { error: expect.stringMatching(/input item 2/) }, pairedItem: [{ item: 1 }] });
		expect(items.slice(1).map((item) => item.pairedItem)).toEqual([[{ item: 0 }], [{ item: 2 }]]);
	});

	it("raises a refusal with the API's own sentence", async () => {
		const refuse = () => ({
			statusCode: 403,
			body: { ok: false, error: { code: 'plan_feature_required', message: 'The plan does not include invitations.' } },
		});
		const { context } = executeContext({ items: 2, parameters: fromItems(), respond: refuse });
		await expect(createInvitations.call(context as never)).rejects.toThrow('The plan does not include invitations.');

		const { items } = await run({ items: 2, parameters: fromItems(), respond: refuse, continueOnFail: true });
		expect(items).toEqual([
			{ json: { error: 'The plan does not include invitations.' }, pairedItem: [{ item: 0 }, { item: 1 }] },
		]);
	});

	it('keeps one request per item for Entries and Numbered Codes', async () => {
		const { requests, items } = await run({
			items: 2,
			parameters: {
				authentication: 'oAuth2',
				surveyId: SURVEY_ID,
				createFrom: 'count',
				count: 3,
				labelPrefix: ' Code ',
				idempotencyKey: '',
			},
		});
		expect(requests.map((request) => request.body)).toEqual([
			{ count: 3, label_prefix: 'Code' },
			{ count: 3, label_prefix: 'Code' },
		]);
		expect(requests.map((request) => request.headers?.['Idempotency-Key'])).toEqual([
			`n8n-4711-${NODE.id}-0-0`,
			`n8n-4711-${NODE.id}-0-1`,
		]);
		// The fake answer creates nothing for a count body: one summary item per request.
		expect(items.map((item) => item.pairedItem)).toEqual([[{ item: 0 }], [{ item: 1 }]]);
	});

	it('refuses a survey ID that would split the path', async () => {
		const { context, requests } = executeContext({
			items: 1,
			parameters: fromItems({ surveyId: { mode: 'id', value: `${SURVEY_ID}/responses` } }),
		});
		await expect(createInvitations.call(context as never)).rejects.toThrow(/single path segment/);
		expect(requests).toHaveLength(0);
	});
});

describe('Invitation → Create, routed per item (AI tool path)', () => {
	const preSend = async (parameters: Record<string, unknown>) => {
		const { context } = createMockContext({ parameters });
		return (await setInvitationsIntoBody.call(context as never, { url: '', body: {} })).body;
	};

	it('sends the one entry of the current item for Input Items', async () => {
		expect(await preSend({ createFrom: 'items', email: ' anna@example.com ', label: '' })).toEqual({
			invites: [{ email: 'anna@example.com' }],
		});
	});

	it('sends Count and Label Prefix for Numbered Codes, and refuses a count out of range', async () => {
		expect(await preSend({ createFrom: 'count', count: 25, labelPrefix: '' })).toEqual({ count: 25 });
		await expect(preSend({ createFrom: 'count', count: 0 })).rejects.toThrow(/"Count"/);
		await expect(preSend({ createFrom: 'count', count: 10001 })).rejects.toThrow(/"Count"/);
	});

	it('splits the answer into one item per invitation, or one summary item', async () => {
		const summary = { created_count: 1, duplicate_count: 0, invalid_count: 0 };
		const node = createMockContext().context;
		const items = await splitCreatedInvitations.call(node as never, [
			{ json: { ok: true, data: { invites: [{ id: 'a' }], summary, invite_only_published: true } } },
		]);
		expect(items.map((item) => item.json)).toEqual([{ id: 'a', summary, invite_only_published: true }]);
		expect(createdInvitationItems(NODE as never, { invites: [], summary, invite_only_published: false })).toEqual([
			{ summary, invite_only_published: false },
		]);
		expect(() => createdInvitationItems(NODE as never, { invites: [] })).toThrow(/no invitation result/);
	});

	it('publishes Survey, Email, Label and the key for Input Items as an AI tool', () => {
		expect(
			publishedToolInputs(new EmpirioAi().description, {
				resource: 'invitation',
				operation: 'create',
				createFrom: 'items',
			}),
		).toEqual(['email', 'idempotencyKey', 'label', 'surveyId']);
	});
});
