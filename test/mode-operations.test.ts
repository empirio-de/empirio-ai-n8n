import type {
	IDataObject,
	IHttpRequestOptions,
	INodeExecutionData,
	INodeProperties,
	PreSendAction,
} from 'n8n-workflow';
import { describe, expect, it } from 'vitest';

import { EmpirioAi } from '../nodes/EmpirioAi/EmpirioAi.node';
import {
	requireFolderChange,
	requireIdParameter,
	setIdempotencyKey,
	setMoveDestinationIntoBody,
} from '../nodes/EmpirioAi/GenericFunctions';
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
const FOLDER_ID = '9f3a8b12-4c5d-4e6f-8a1b-0c2d3e4f5a6b';

const { description } = new EmpirioAi();
const { properties } = description;

/** A context for one preSend or postReceive, serving parameters by their dotted path. */
function context(parameters: Record<string, unknown>, respond?: () => unknown) {
	return createMockContext({ parameters, respond }).context;
}

async function runPreSend(action: PreSendAction, parameters: Record<string, unknown>, body = {}) {
	const result = await action.call(
		context(parameters) as never,
		{
			url: '',
			body: { ...body },
		} as IHttpRequestOptions,
	);
	return result.body as IDataObject;
}

/**
 * The cross-tool naming table of the survey-mode feature: resource, value,
 * display name, method and path. Docs and the repository parity guard read the
 * same names, so they are pinned together with the route.
 */
const NAMING: Array<[string, string, string, string, string]> = [
	['folder', 'getAll', 'Get Many', 'GET', '/folders'],
	['folder', 'create', 'Create', 'POST', '/folders'],
	['folder', 'update', 'Update', 'PATCH', `/folders/${FOLDER_ID}`],
	['folder', 'delete', 'Delete', 'DELETE', `/folders/${FOLDER_ID}`],
	['survey', 'moveToFolder', 'Move to Folder', 'PATCH', `/surveys/${SURVEY_ID}/folder`],
];

const PATH_PARAMETERS = {
	surveyId: SURVEY_ID,
	folderId: FOLDER_ID,
};

describe('survey-mode operations route to the current contract', () => {
	it.each(NAMING)('%s:%s (%s) is %s %s', (resource, operation, name, method, url) => {
		expect(findOperation(properties, resource, operation).name).toBe(name);
		expect(resolveRequest(properties, resource, operation, PATH_PARAMETERS)).toEqual({
			method,
			url,
		});
	});

	it('offers the Folder resource exactly the operations of the naming table', () => {
		expect(operationValues(properties, 'folder').sort()).toEqual(
			NAMING.filter(([candidate]) => candidate === 'folder')
				.map(([, operation]) => operation)
				.sort(),
		);
	});

	it('no longer offers the noun-verb operations on Survey', () => {
		const values = operationValues(properties, 'survey');
		for (const old of [
			'live_session_start',
			'live_session_end',
			'live_session_list',
			'template_list',
			'folder_list',
			'survey_move',
		]) {
			expect(values).not.toContain(old);
		}
	});

	it('names the folder list read "Get Many" with a "Get many …" action', () => {
		const operation = findOperation(properties, 'folder', 'getAll');
		expect(operation.name).toBe('Get Many');
		expect(operation.action).toMatch(/^Get many /);
	});

	it('sends an idempotency key on every write and on no read', () => {
		for (const [resource, operation, , method] of NAMING) {
			const preSend = findOperation(properties, resource, operation).routing?.send?.preSend ?? [];
			if (method === 'GET')
				expect(preSend, `${resource}:${operation}`).not.toContain(setIdempotencyKey);
			else expect(preSend, `${resource}:${operation}`).toContain(setIdempotencyKey);
		}
	});

	it('declares the contract idempotency key on every write, without an editor control', () => {
		for (const [resource, operation, , method] of NAMING) {
			if (method === 'GET') continue;
			const fields = visibleFields(properties, { resource, operation }).map((field) => field.name);
			expect(fields, `${resource}:${operation}`).toContain('idempotencyKey');
		}
	});

	it('cuts the folder list to Limit itself', () => {
		expect(outputActions(findOperation(properties, 'folder', 'getAll'))).toEqual([
			{ type: 'rootProperty', properties: { property: 'data.folders' } },
			limitUnlessReturnAll,
		]);
	});

	it('picks every ID from a dropdown that also takes an expression', () => {
		const loaders: Array<[Record<string, unknown>, string, string]> = [
			[{ resource: 'folder', operation: 'delete' }, 'folderId', 'getFolders'],
			[
				{ resource: 'survey', operation: 'moveToFolder', moveDestination: 'folder' },
				'folderId',
				'getFolders',
			],
		];
		for (const [parameters, name, method] of loaders) {
			const field = visibleFields(properties, parameters).find(
				(candidate) => candidate.name === name,
			);
			expect(field?.type, name).toBe('options');
			expect(field?.typeOptions?.loadOptionsMethod, name).toBe(method);
			expect(field?.noDataExpression, name).toBeUndefined();
			expect(String(field?.description), name).toMatch(/specify an ID using an/);
		}
	});

	it('reuses no parameter name for a different meaning across the new operations', () => {
		// The collision this guards against: `mode` meaning the survey mode on
		// one operation and manual/AI on another, so a node switched between
		// them would keep a value the other refuses.
		const surveyModeFields = properties.filter((field) => field.name === 'surveyMode');
		expect(
			surveyModeFields.every((field) =>
				field.displayOptions?.show?.operation?.some((operation) =>
					['create', 'changeMode'].includes(String(operation)),
				),
			),
		).toBe(true);
		const limits = properties.filter((field) => field.name === 'limit');
		for (const field of limits) expect(field.displayName).toBe('Limit');
	});
});

describe('irreversible operations carry a notice, never a confirmation toggle', () => {
	it.each([
		['folder', 'delete', 'deleteFolderNotice', /not deleted/],
	])('%s:%s', (resource, operation, notice, text) => {
		const fields = visibleFields(properties, { resource, operation });
		const field = fields.find((candidate) => candidate.name === notice);
		expect(field?.type).toBe('notice');
		expect(field?.displayName).toMatch(text);
		expect(field?.displayName).not.toMatch(/;/);
		expect(fields.some((candidate) => /confirm/i.test(candidate.name))).toBe(false);
	});

	it.each([
		['folder', 'delete', ['folderId', 'idempotencyKey']],
	])('%s:%s publishes exactly these inputs to a model', (resource, operation, inputs) => {
		// The README's "Use as an AI tool" table prints these sets.
		expect(publishedToolInputs(description, { resource, operation })).toEqual(inputs);
	});
});

describe('path IDs are checked before they reach a URL', () => {
	it.each(['', '  ', 'abc/end', 'abc%2Fend'])('refuses %j', async (value) => {
		await expect(
			runPreSend(requireIdParameter('folderId', 'Folder'), { folderId: value }),
		).rejects.toThrow(/Folder|folder/);
	});

	it('lets a plain ID through', async () => {
		await expect(
			runPreSend(requireIdParameter('folderId', 'Folder'), { folderId: FOLDER_ID }),
		).resolves.toEqual({});
	});
});

describe('Survey → Move to Folder', () => {
	it('sends exactly one destination', async () => {
		expect(
			await runPreSend(setMoveDestinationIntoBody, {
				moveDestination: 'folder',
				folderId: FOLDER_ID,
			}),
		).toEqual({ folder_id: FOLDER_ID });
		expect(
			await runPreSend(setMoveDestinationIntoBody, {
				moveDestination: 'name',
				folderName: ' Work ',
				createIfMissing: true,
			}),
		).toEqual({ folder_name: 'Work', create_if_missing: true });
		expect(
			await runPreSend(setMoveDestinationIntoBody, {
				moveDestination: 'name',
				folderName: 'Work',
				createIfMissing: false,
			}),
		).toEqual({ folder_name: 'Work' });
		expect(await runPreSend(setMoveDestinationIntoBody, { moveDestination: 'top' })).toEqual({
			folder_id: null,
		});
	});

	it('refuses an empty destination instead of filing the survey at the top level', async () => {
		await expect(
			runPreSend(setMoveDestinationIntoBody, { moveDestination: 'folder', folderId: '' }),
		).rejects.toThrow(/Choose the folder/);
		await expect(
			runPreSend(setMoveDestinationIntoBody, { moveDestination: 'name', folderName: '  ' }),
		).rejects.toThrow(/name of the folder/);
		await expect(
			runPreSend(setMoveDestinationIntoBody, { moveDestination: 'somewhere' }),
		).rejects.toThrow(/Destination/);
	});
});

describe('Folder → Update', () => {
	it('needs a new name or a new position', async () => {
		await expect(runPreSend(requireFolderChange, { folderUpdateFields: {} })).rejects.toThrow(
			/new name or a new position/,
		);
		await expect(
			runPreSend(requireFolderChange, { folderUpdateFields: { name: '  ' } }),
		).rejects.toThrow(/new name or a new position/);
		await expect(
			runPreSend(requireFolderChange, { folderUpdateFields: { position: 0 } }),
		).resolves.toEqual({});
	});

	it('routes the name and the position into the body', () => {
		const fields = visibleFields(properties, { resource: 'folder', operation: 'update' }).find(
			(field) => field.name === 'folderUpdateFields',
		)?.options as INodeProperties[];
		expect(fields.map((field) => [field.name, field.routing?.send?.property])).toEqual([
			['name', 'name'],
			['position', 'position'],
		]);
	});
});

describe('lists the API returns whole', () => {
	it('cuts a list the API returns whole to Limit unless Return All is on', async () => {
		const items = [1, 2, 3].map((id) => ({ json: { id } }));
		const cut = limitUnlessReturnAll as unknown as (
			this: unknown,
			i: INodeExecutionData[],
		) => Promise<INodeExecutionData[]>;
		expect(await cut.call(context({ returnAll: false, limit: 2 }), items)).toHaveLength(2);
		expect(await cut.call(context({ returnAll: true }), items)).toHaveLength(3);
		await expect(cut.call(context({ returnAll: false, limit: 0 }), items)).rejects.toThrow(/Limit/);
	});
});
