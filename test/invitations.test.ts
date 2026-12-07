import type { IDataObject, IHttpRequestOptions, PreSendAction } from 'n8n-workflow';
import { describe, expect, it } from 'vitest';

import { EmpirioAi } from '../nodes/EmpirioAi/EmpirioAi.node';
import { setIdempotencyKey } from '../nodes/EmpirioAi/GenericFunctions';
import {
	getInvitations,
	setInvitationChangesIntoBody,
	setInvitationsIntoBody,
	splitInvitationList,
} from '../nodes/EmpirioAi/Invitations';
import { limitUnlessReturnAll } from '../nodes/EmpirioAi/Pagination';
import {
	createMockContext,
	findOperation,
	operationValues,
	outputActions,
	publishedToolInputs,
	resolveRequest,
	visibleFields,
} from './helpers';

const SURVEY_ID = '3f8d4b21-7a95-4c6e-89b1-2d5e7f1c9a34';
const INVITE_ID = '7b2e9c41-5d6a-4f80-9b13-2c4d6e8f0a12';

const { description } = new EmpirioAi();
const { properties } = description;

const NAMING: Array<[string, string, string, string]> = [
	['getAll', 'Get Many', 'GET', `/surveys/${SURVEY_ID}/invites`],
	['create', 'Create', 'POST', `/surveys/${SURVEY_ID}/invites`],
	['update', 'Update', 'PATCH', `/surveys/${SURVEY_ID}/invites/${INVITE_ID}`],
	['delete', 'Delete', 'DELETE', `/surveys/${SURVEY_ID}/invites/${INVITE_ID}`],
];

async function runPreSend(action: PreSendAction, parameters: Record<string, unknown>) {
	const context = createMockContext({ parameters }).context;
	const result = await action.call(context as never, { url: '', body: {} } as IHttpRequestOptions);
	return result.body as IDataObject;
}

describe('Invitation resource', () => {
	it.each(NAMING)('%s (%s) is %s %s', (operation, name, method, url) => {
		expect(findOperation(properties, 'invitation', operation).name).toBe(name);
		expect(
			resolveRequest(properties, 'invitation', operation, { surveyId: SURVEY_ID, inviteId: INVITE_ID }),
		).toEqual({ method, url });
	});

	it('offers exactly the operations of the naming table', () => {
		expect(operationValues(properties, 'invitation').sort()).toEqual(
			NAMING.map(([operation]) => operation).sort(),
		);
	});

	it('returns one item per invitation from Get Many', () => {
		const operation = findOperation(properties, 'invitation', 'getAll');
		expect(operation.action).toMatch(/^Get many /);
		expect(outputActions(operation)).toEqual([splitInvitationList, limitUnlessReturnAll]);
	});

	it.each([true, false])('keeps invite_only_published (%s) on every Get Many item', async (inviteOnly) => {
		const context = createMockContext().context;
		const items = await splitInvitationList.call(context as never, [
			{
				json: {
					ok: true,
					data: {
						invites: [
							{ id: 'a', code: 'AAAA' },
							{ id: 'b', code: 'BBBB' },
						],
						invite_only_published: inviteOnly,
					},
				},
			},
		]);
		expect(items.map((item) => item.json)).toEqual([
			{ id: 'a', code: 'AAAA', invite_only_published: inviteOnly },
			{ id: 'b', code: 'BBBB', invite_only_published: inviteOnly },
		]);
	});

	it('emits no item for a survey without invitations, and refuses another shape', async () => {
		const context = createMockContext().context;
		await expect(
			splitInvitationList.call(context as never, [
				{ json: { ok: true, data: { invites: [], invite_only_published: true } } },
			]),
		).resolves.toEqual([]);
		await expect(
			splitInvitationList.call(context as never, [{ json: { ok: true, data: { invites: [] } } }]),
		).rejects.toThrow(/no invitation list/);
	});

	it('sends an idempotency key on every write and declares it without an editor control', () => {
		for (const [operation, , method] of NAMING) {
			const preSend = findOperation(properties, 'invitation', operation).routing?.send?.preSend ?? [];
			if (method === 'GET') {
				expect(preSend).not.toContain(setIdempotencyKey);
				continue;
			}
			expect(preSend, operation).toContain(setIdempotencyKey);
			const fields = visibleFields(properties, { resource: 'invitation', operation });
			expect(fields.find((field) => field.name === 'idempotencyKey')?.type, operation).toBe('hidden');
		}
	});

	it('picks the invitation from a dropdown that also takes an expression', () => {
		for (const operation of ['update', 'delete']) {
			const field = visibleFields(properties, { resource: 'invitation', operation }).find(
				(candidate) => candidate.name === 'inviteId',
			);
			expect(field?.typeOptions?.loadOptionsMethod).toBe('getInvitations');
			expect(String(field?.description)).toMatch(/specify an ID using an/);
		}
	});

	it.each([['delete', 'deleteInvitationNotice', /cannot be undone/]])('%s carries a notice, never a confirmation toggle', (operation, notice, text) => {
		const fields = visibleFields(properties, { resource: 'invitation', operation });
		const field = fields.find((candidate) => candidate.name === notice);
		expect(field?.type).toBe('notice');
		expect(field?.displayName).toMatch(text);
		expect(fields.some((candidate) => /confirm/i.test(candidate.name))).toBe(false);
	});
});

describe('Invitation operations as an AI tool', () => {
	it.each(['delete'])('%s publishes the inputs the README lists', (operation) => {
		// The README's "Survey-mode operations as an AI tool" table prints these sets.
		expect(publishedToolInputs(description, { resource: 'invitation', operation })).toEqual([
			'idempotencyKey',
			'inviteId',
			'surveyId',
		]);
	});
});

describe('Invitation → Create', () => {
	it('sends the rows as invites, trimmed, without empty keys', async () => {
		expect(
			await runPreSend(setInvitationsIntoBody, {
				createFrom: 'entries',
				invites: {
					invite: [
						{ email: ' anna@example.com ', label: '' },
						{ email: '', label: ' Customer 4711 ' },
						{ email: 'ben@example.com', label: 'Ben' },
					],
				},
			}),
		).toEqual({
			invites: [
				{ email: 'anna@example.com' },
				{ label: 'Customer 4711' },
				{ email: 'ben@example.com', label: 'Ben' },
			],
		});
	});

	it('refuses an empty list and a row without email or label', async () => {
		await expect(
			runPreSend(setInvitationsIntoBody, { createFrom: 'entries', invites: {} }),
		).rejects.toThrow(/at least one invitation/);
		await expect(
			runPreSend(setInvitationsIntoBody, {
				createFrom: 'entries',
				invites: { invite: [{ email: 'a@example.com' }, { email: ' ', label: '' }] },
			}),
		).rejects.toThrow(/Invitation 2 needs an email address/);
	});

	it('sends Count and Label Prefix for numbered codes', async () => {
		expect(
			await runPreSend(setInvitationsIntoBody, { createFrom: 'count', count: 5, labelPrefix: ' Code ' }),
		).toEqual({ count: 5, label_prefix: 'Code' });
		const fields = visibleFields(properties, {
			resource: 'invitation',
			operation: 'create',
			createFrom: 'count',
		});
		expect(fields.map((field) => field.name)).toEqual(expect.arrayContaining(['count', 'labelPrefix']));
		expect(fields.map((field) => field.name)).not.toContain('invites');
		expect(fields.map((field) => field.name)).not.toContain('email');
	});

	it('offers Email and Label of the current item for Input Items', () => {
		const names = visibleFields(properties, {
			resource: 'invitation',
			operation: 'create',
			createFrom: 'items',
		}).map((field) => field.name);
		expect(names).toEqual(expect.arrayContaining(['email', 'label']));
		expect(names).not.toContain('invites');
		expect(names).not.toContain('count');
	});
});

describe('Invitation → Update', () => {
	const update = (fields: Record<string, unknown>) =>
		runPreSend(setInvitationChangesIntoBody, { invitationUpdateFields: fields });

	it('sends a label, its removal and Active', async () => {
		expect(await update({ label: ' Anna ' })).toEqual({ label: 'Anna' });
		expect(await update({ removeLabel: true })).toEqual({ label: null });
		expect(await update({ isActive: false })).toEqual({ is_active: false });
		expect(await update({ label: 'Anna', isActive: true })).toEqual({ label: 'Anna', is_active: true });
	});

	it('renews the code, not together with Active turned off', async () => {
		expect(await update({ renewCode: true })).toEqual({ renew_code: true });
		expect(await update({ renewCode: false, isActive: true })).toEqual({ is_active: true });
		await expect(update({ renewCode: true, isActive: false })).rejects.toThrow(/cannot be combined/);
	});

	it('refuses nothing to change, and a label together with its removal', async () => {
		await expect(update({})).rejects.toThrow(/Add a new label/);
		await expect(update({ label: '  ' })).rejects.toThrow(/Add a new label/);
		await expect(update({ label: 'Anna', removeLabel: true })).rejects.toThrow(/not both/);
		await expect(update({ isActive: 'paused' })).rejects.toThrow(/"Active" has to be on or off/);
	});
});

describe('invitation dropdown', () => {
	it('labels each invitation by label and email with its status', async () => {
		const { context, requests } = createMockContext({
			parameters: { surveyId: SURVEY_ID },
			respond: () => ({
				ok: true,
				data: {
					invites: [
						{ id: 'a', label: 'Customer 4711', email: null, status: 'pending' },
						{ id: 'b', label: 'Ben', email: 'ben@example.com', status: 'completed' },
						{ id: '', label: 'broken' },
					],
					invite_only_published: true,
				},
			}),
		});
		context.getCurrentNodeParameter = () => SURVEY_ID;
		const options = await getInvitations.call(context);
		expect(options).toEqual([
			{ name: 'Customer 4711 (pending)', value: 'a' },
			{ name: 'Ben · ben@example.com (completed)', value: 'b' },
		]);
		expect(String(requests[0]?.options.url)).toContain(`/surveys/${SURVEY_ID}/invites`);
	});
});
