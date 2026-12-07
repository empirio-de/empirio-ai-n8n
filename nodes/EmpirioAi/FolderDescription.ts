import type { INodeProperties } from 'n8n-workflow';

import { requireIdParameter, setIdempotencyKey } from './GenericFunctions';
import { requireFolderChange } from './Organization';
import { limitUnlessReturnAll } from './Pagination';

/**
 * Your own and shared folders. Folder membership and survey access have
 * separate roles. Survey → Move to Folder controls placement and adding content.
 */

/** Every successful REST v1 payload sits under `data`. */
const unwrapData: NonNullable<INodeProperties['routing']>['output'] = {
	postReceive: [{ type: 'rootProperty', properties: { property: 'data' } }],
};

const show = (operation: string[]) => ({ show: { resource: ['folder'], operation } });

const folderOperationOptions: NonNullable<INodeProperties['options']> = [
	{
		name: 'Create',
		value: 'create',
		action: 'Create a folder',
		description:
			'Create a folder, or get the one you already have with that name. Names ignore case.',
		routing: {
			request: { method: 'POST', url: '/folders' },
			send: { preSend: [setIdempotencyKey] },
			output: unwrapData,
		},
	},
	{
		name: 'Delete',
		value: 'delete',
		action: 'Delete a folder',
		description: 'Delete a folder and end access granted through it. Its surveys are kept.',
		routing: {
			request: { method: 'DELETE', url: '=/folders/{{$parameter.folderId}}' },
			send: { preSend: [setIdempotencyKey] },
			output: unwrapData,
		},
	},
	{
		// n8n's word for a list read; see `survey:getAll`. The API returns
		// every folder in one answer, so Limit is applied to that list.
		name: 'Get Many',
		value: 'getAll',
		action: 'Get many folders',
		description: 'List your folders in list order, one item per folder',
		routing: {
			request: { method: 'GET', url: '/folders' },
			output: {
				postReceive: [
					{ type: 'rootProperty', properties: { property: 'data.folders' } },
					limitUnlessReturnAll,
				],
			},
		},
	},
	{
		name: 'Update',
		value: 'update',
		action: 'Update a folder',
		description: 'Rename a folder or move it to another place in your folder list',
		routing: {
			request: { method: 'PATCH', url: '=/folders/{{$parameter.folderId}}' },
			send: { preSend: [requireFolderChange, setIdempotencyKey] },
			output: unwrapData,
		},
	},
];

export const folderOperations: INodeProperties[] = [
	{
		displayName: 'Operation',
		name: 'operation',
		type: 'options',
		noDataExpression: true,
		default: 'getAll',
		displayOptions: { show: { resource: ['folder'] } },
		options: folderOperationOptions,
	},
];

export const folderFields: INodeProperties[] = [
	{
		displayName: 'Folder Name or ID',
		name: 'folderId',
		type: 'options',
		typeOptions: { loadOptionsMethod: 'getFolders' },
		default: '',
		required: true,
		displayOptions: show([
			'delete',
			'update',
			'getCollaborators',
			'invite',
			'updateCollaborator',
			'removeCollaborator',
			'revokeInvitation',
			'leave',
			'removeSurvey',
		]),
		routing: { send: { preSend: [requireIdParameter('folderId', 'Folder')] } },
		description:
			'The folder to act on. Choose from the list, or specify an ID using an <a href="https://docs.n8n.io/code/expressions/">expression</a>.',
	},
	{
		displayName: 'Name',
		name: 'name',
		type: 'string',
		default: '',
		required: true,
		placeholder: 'e.g. Customer feedback',
		displayOptions: show(['create']),
		routing: { send: { type: 'body', property: 'name' } },
		description: 'The folder name, 1 to 80 characters. Names are unique per person, ignoring case.',
	},
	{
		displayName: 'Update Fields',
		name: 'folderUpdateFields',
		type: 'collection',
		placeholder: 'Add Field',
		default: {},
		displayOptions: show(['update']),
		options: [
			{
				displayName: 'Name',
				name: 'name',
				type: 'string',
				default: '',
				routing: {
					send: {
						type: 'body',
						property: 'name',
						value: '={{ String($value).trim() || undefined }}',
					},
				},
				description: 'The new folder name, 1 to 80 characters',
			},
			{
				displayName: 'Position',
				name: 'position',
				type: 'number',
				default: 0,
				typeOptions: { minValue: 0, maxValue: 999, numberPrecision: 0 },
				routing: { send: { type: 'body', property: 'position' } },
				description:
					'The new place in your folder list, counted from 0 for the top. The other folders shift.',
			},
		],
	},
	{
		displayName:
			'This deletes the folder and ends access granted through it. Its surveys are <b>not deleted</b>: they move out of the folder and stay in your survey list. The folder itself cannot be brought back, but creating one of the same name is always possible.',
		name: 'deleteFolderNotice',
		type: 'notice',
		default: '',
		displayOptions: show(['delete']),
	},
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
		displayOptions: { show: { resource: ['folder'], operation: ['getAll'], returnAll: [false] } },
		description: 'Max number of results to return',
	},
	{
		displayName: 'Idempotency Key',
		name: 'idempotencyKey',
		// The contract's `idempotency_key`, without an editor control: a stored value
		// (imported workflow, `$fromAI`) is sent, otherwise one is derived. See Idempotency.ts.
		type: 'hidden',
		default: '',
		displayOptions: show([
			'create',
			'delete',
			'update',
			'invite',
			'acceptInvitation',
			'rejectInvitation',
			'updateCollaborator',
			'removeCollaborator',
			'revokeInvitation',
			'leave',
			'removeSurvey',
		]),
	},
];
