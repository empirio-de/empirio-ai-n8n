import type { INodeProperties } from 'n8n-workflow';

import { requireIdParameter, requireSurveyId, setIdempotencyKey } from './GenericFunctions';
import {
	MAX_INVITATIONS,
	MAX_LABEL_LENGTH,
	MAX_LABEL_PREFIX_LENGTH,
	setInvitationChangesIntoBody,
	setInvitationsIntoBody,
	splitCreatedInvitations,
	splitInvitationList,
} from './Invitations';
import { limitUnlessReturnAll } from './Pagination';
import { surveyLocator } from './SurveyLocator';

/**
 * Participant invitations of a survey: personal access codes, each for one
 * person, with an email address, a label (a name, customer number or own user
 * ID) or both. List, create, relabel, revoke or reactivate, renew a code and
 * delete. Invitation emails are sent from the web editor, never from here.
 *
 * The codes take effect while the published survey admits invited people only
 * (`invite_only_published`); Survey → Update sets the access mode (Share → Access Control)
 * and it applies from the next publish.
 *
 * Every request names its method and URL as literals: the repository's parity
 * guard reads them from this file as text to match them against the API routes.
 *
 * Create runs as a custom operation in a workflow (`InvitationCreate.ts`, which
 * sends Input Items as one request); its routing below serves the AI tool path,
 * where n8n always routes, one item per call.
 */

/** Every successful REST v1 payload sits under `data`. */
const unwrapData: NonNullable<INodeProperties['routing']>['output'] = {
	postReceive: [{ type: 'rootProperty', properties: { property: 'data' } }],
};

const show = (operation: string[]) => ({ show: { resource: ['invitation'], operation } });

export const invitationOperations: INodeProperties[] = [
	{
		displayName: 'Operation',
		name: 'operation',
		type: 'options',
		noDataExpression: true,
		default: 'getAll',
		displayOptions: { show: { resource: ['invitation'] } },
		options: [
			{
				name: 'Create',
				value: 'create',
				action: 'Create invitations',
				description:
					'Add invitations, each with its own access code and participation link, one item per created invitation. Entries whose email address or label already exists are skipped. No email is sent.',
				routing: {
					request: { method: 'POST', url: '=/surveys/{{$parameter.surveyId}}/invites' },
					send: { preSend: [setInvitationsIntoBody, setIdempotencyKey] },
					output: { postReceive: [splitCreatedInvitations] },
				},
			},
			{
				name: 'Delete',
				value: 'delete',
				action: 'Delete an invitation',
				description:
					'Delete an invitation. Its code stops working at once. Responses already given are kept.',
				routing: {
					request: {
						method: 'DELETE',
						url: '=/surveys/{{$parameter.surveyId}}/invites/{{$parameter.inviteId}}',
					},
					send: { preSend: [setIdempotencyKey] },
					output: unwrapData,
				},
			},
			{
				// n8n's word for a list read; see `survey:getAll`. The API returns
				// every invitation in one answer, so Limit is applied to that list.
				name: 'Get Many',
				value: 'getAll',
				action: 'Get many invitations',
				description:
					'List the invitations of a survey with their codes, newest first, one item per invitation. Each item carries invite_only_published: whether the published survey admits invited people only, so the codes are in force.',
				routing: {
					request: { method: 'GET', url: '=/surveys/{{$parameter.surveyId}}/invites' },
					output: { postReceive: [splitInvitationList, limitUnlessReturnAll] },
				},
			},
			{
				name: 'Update',
				value: 'update',
				action: 'Update an invitation',
				description: 'Change the label of an invitation, revoke it, make it usable again or give it a new code',
				routing: {
					request: {
						method: 'PATCH',
						url: '=/surveys/{{$parameter.surveyId}}/invites/{{$parameter.inviteId}}',
					},
					send: { preSend: [setInvitationChangesIntoBody, setIdempotencyKey] },
					output: unwrapData,
				},
			},
		],
	},
];

export const invitationFields: INodeProperties[] = [
	{
		...surveyLocator,
		// See the same block in SurveyDescription: attached to this copy of the
		// locator rather than to the shared object the trigger node also uses.
		routing: { send: { preSend: [requireSurveyId] } },
		displayOptions: { show: { resource: ['invitation'] } },
		description: 'The survey whose invitations to work with',
	},
	{
		displayName: 'Invitation Name or ID',
		name: 'inviteId',
		type: 'options',
		typeOptions: { loadOptionsDependsOn: ['surveyId.value'], loadOptionsMethod: 'getInvitations' },
		default: '',
		required: true,
		displayOptions: show(['delete', 'update']),
		routing: { send: { preSend: [requireIdParameter('inviteId', 'Invitation')] } },
		description:
			'The invitation to act on, by label or email address. Choose from the list, or specify an ID using an <a href="https://docs.n8n.io/code/expressions/">expression</a>.',
	},

	/* -------------------------------------------------------------------- */
	/*                           invitation:create                          */
	/* -------------------------------------------------------------------- */
	{
		displayName:
			'Codes take effect while the published survey admits <b>invited people only</b>. Choose that access with Survey → Update (Share → Access Control: Invite-Only), then publish; invitations can be prepared before.',
		name: 'invitationAccessNotice',
		type: 'notice',
		default: '',
		displayOptions: show(['create']),
	},
	{
		displayName: 'Create From',
		name: 'createFrom',
		type: 'options',
		noDataExpression: true,
		default: 'entries',
		options: [
			{
				name: 'Entries',
				value: 'entries',
				description: 'One invitation per row, with an email address, a label or both',
			},
			{
				name: 'Input Items',
				value: 'items',
				description:
					'One invitation per incoming item, for example per row of a sheet. All items go to empirio.ai in one request.',
			},
			{
				name: 'Numbered Codes',
				value: 'count',
				description: 'A number of invitations without email, labeled with a running number',
			},
		],
		displayOptions: show(['create']),
		description: 'How to describe the invitations to add',
	},
	{
		displayName: 'Invitations',
		name: 'invites',
		type: 'fixedCollection',
		typeOptions: { multipleValues: true, sortable: true },
		placeholder: 'Add Invitation',
		default: {},
		displayOptions: { show: { resource: ['invitation'], operation: ['create'], createFrom: ['entries'] } },
		description: `Up to ${MAX_INVITATIONS.toLocaleString('en-US')} invitations. A survey holds at most ${MAX_INVITATIONS.toLocaleString('en-US')}.`,
		options: [
			{
				displayName: 'Invitation',
				name: 'invite',
				values: [
					{
						displayName: 'Email',
						name: 'email',
						type: 'string',
						placeholder: 'name@email.com',
						default: '',
						description: 'Email address of the invited person. Stored in lower case and unique within the survey.',
					},
					{
						displayName: 'Label',
						name: 'label',
						type: 'string',
						placeholder: 'e.g. Customer 4711',
						default: '',
						description: `A name, customer number or your own user ID, up to ${MAX_LABEL_LENGTH} characters and unique within the survey`,
					},
				],
			},
		],
	},
	{
		displayName: 'Email',
		name: 'email',
		type: 'string',
		placeholder: 'name@email.com',
		default: '',
		displayOptions: { show: { resource: ['invitation'], operation: ['create'], createFrom: ['items'] } },
		hint: 'Map the column of the incoming item, for example {{ $json.email }}',
		description:
			"The current item's email address. Stored in lower case and unique within the survey. Each item needs an email address, a label or both.",
	},
	{
		displayName: 'Label',
		name: 'label',
		type: 'string',
		placeholder: 'e.g. Customer 4711',
		default: '',
		displayOptions: { show: { resource: ['invitation'], operation: ['create'], createFrom: ['items'] } },
		hint: 'Map the column of the incoming item, for example {{ $json.name }}',
		description: `The current item's name, customer number or own user ID, up to ${MAX_LABEL_LENGTH} characters and unique within the survey`,
	},
	{
		displayName:
			`Every incoming item becomes one entry, and all of them are created in one request (${MAX_INVITATIONS.toLocaleString('en-US')} per request), so a long list does not use up the write limit. The node outputs one item per created invitation.`,
		name: 'inputItemsNotice',
		type: 'notice',
		default: '',
		displayOptions: { show: { resource: ['invitation'], operation: ['create'], createFrom: ['items'] } },
	},
	{
		displayName: 'Count',
		name: 'count',
		type: 'number',
		default: 10,
		typeOptions: { minValue: 1, maxValue: MAX_INVITATIONS, numberPrecision: 0 },
		displayOptions: { show: { resource: ['invitation'], operation: ['create'], createFrom: ['count'] } },
		description: `How many invitations to create, 1 to ${MAX_INVITATIONS.toLocaleString('en-US')}`,
	},
	{
		displayName: 'Label Prefix',
		name: 'labelPrefix',
		type: 'string',
		default: 'Code',
		displayOptions: { show: { resource: ['invitation'], operation: ['create'], createFrom: ['count'] } },
		description: `Text before the running number, up to ${MAX_LABEL_PREFIX_LENGTH} characters. "Code" gives Code 001, Code 002 and so on, continuing after the highest number with this prefix. Leave empty for plain numbers.`,
	},

	/* -------------------------------------------------------------------- */
	/*                           invitation:update                          */
	/* -------------------------------------------------------------------- */
	{
		displayName: 'Update Fields',
		name: 'invitationUpdateFields',
		type: 'collection',
		placeholder: 'Add Field',
		default: {},
		displayOptions: show(['update']),
		options: [
			{
				displayName: 'Label',
				name: 'label',
				type: 'string',
				default: '',
				description: `The new label, up to ${MAX_LABEL_LENGTH} characters and unique within the survey`,
			},
			{
				displayName: 'Remove Label',
				name: 'removeLabel',
				type: 'boolean',
				default: true,
				description: 'Whether to remove the label. Only an invitation with an email address can be without one.',
			},
			{
				displayName: 'Active',
				name: 'isActive',
				type: 'boolean',
				default: false,
				description:
					'Whether the code admits its person. Off revokes it: the code admits nobody, and a participation running with it ends. On makes it usable again with the same code, which is not possible after a completed participation. Setting the state the invitation already has changes nothing.',
			},
			{
				displayName: 'Renew Code',
				name: 'renewCode',
				type: 'boolean',
				default: true,
				description:
					'Whether to give the invitation a new code. The old code stops working at once, also in links already sent, a participation running with it ends and a revoked invitation becomes usable again. Not together with Active turned off.',
			},
		],
	},

	/* -------------------------------------------------------------------- */
	/*                           invitation:delete                          */
	/* -------------------------------------------------------------------- */
	{
		displayName:
			'This deletes the invitation, and its code stops working at once. It <b>cannot be undone</b>. Responses already given are kept. To stop a code for a while, use Update with Active turned off.',
		name: 'deleteInvitationNotice',
		type: 'notice',
		default: '',
		displayOptions: show(['delete']),
	},

	/* -------------------------------------------------------------------- */
	/*                           invitation:getAll                          */
	/* -------------------------------------------------------------------- */
	{
		displayName: 'Return All',
		name: 'returnAll',
		type: 'boolean',
		default: false,
		displayOptions: show(['getAll']),
		description: 'Whether to return all results or only up to a given limit',
	},
	{
		displayName: 'Limit',
		name: 'limit',
		type: 'number',
		default: 50,
		typeOptions: { minValue: 1 },
		displayOptions: { show: { resource: ['invitation'], operation: ['getAll'], returnAll: [false] } },
		description: 'Max number of results to return',
	},

	{
		displayName: 'Idempotency Key',
		name: 'idempotencyKey',
		// The contract's `idempotency_key`, without an editor control: a stored value
		// (imported workflow, `$fromAI`) is sent, otherwise one is derived. See Idempotency.ts.
		type: 'hidden',
		default: '',
		displayOptions: show(['create', 'delete', 'update']),
	},
];
