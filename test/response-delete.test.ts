import { describe, expect, it } from 'vitest';
import type { IHttpRequestOptions } from 'n8n-workflow';

import { EmpirioAi } from '../nodes/EmpirioAi/EmpirioAi.node';
import {
	requireDeleteAllConfirmation,
	setDeleteRowNumbers,
	setIdempotencyKey,
} from '../nodes/EmpirioAi/GenericFunctions';
import { createMockContext, findOperation, resolveRequest, visibleFields } from './helpers';

/**
 * `response:delete` is the only operation in the node that destroys data, and
 * the node is exposed to n8n AI agents (`usableAsTool: true`). Both guards below
 * exist because of that combination, so both are pinned here: a `mode: "all"`
 * request without the node-level confirmation must never reach the API, and a
 * row list must arrive as integers rather than the string the field holds.
 */

const SURVEY_ID = '3f8d4b21-7a95-4c6e-89b1-2d5e7f1c9a34';
const { properties } = new EmpirioAi().description;

/** Run a preSend hook against a parameter set and return the resulting request. */
async function runPreSend(
	hook: typeof setDeleteRowNumbers,
	parameters: Record<string, unknown>,
	initial: IHttpRequestOptions = { url: '' },
): Promise<IHttpRequestOptions> {
	const { context } = createMockContext({ parameters });
	return await hook.call(context, initial);
}

describe('response:delete routing', () => {
	it('sends DELETE to the survey responses collection', () => {
		expect(resolveRequest(properties, 'response', 'delete', { surveyId: SURVEY_ID })).toEqual({
			method: 'DELETE',
			url: `/surveys/${SURVEY_ID}/responses`,
		});
	});

	it('runs the confirmation guard before anything else', () => {
		const preSend = findOperation(properties, 'response', 'delete').routing?.send?.preSend;

		expect(preSend).toEqual([
			requireDeleteAllConfirmation,
			setDeleteRowNumbers,
			setIdempotencyKey,
		]);
	});

	it('offers the row list only for mode rows, and the confirmation only for mode all', () => {
		const names = (deleteMode: string) =>
			visibleFields(properties, { resource: 'response', operation: 'delete', deleteMode }).map(
				(field) => field.name,
			);

		expect(names('rows')).toContain('rowNumbers');
		expect(names('rows')).not.toContain('confirmDeleteAll');
		expect(names('all')).toContain('confirmDeleteAll');
		expect(names('all')).not.toContain('rowNumbers');
	});
});

describe('delete-all confirmation', () => {
	it('refuses mode all while the confirmation is off', async () => {
		await expect(
			runPreSend(requireDeleteAllConfirmation, { deleteMode: 'all', confirmDeleteAll: false }),
		).rejects.toThrow(/Confirm Delete All/);
	});

	it('refuses mode all when the confirmation is absent entirely', async () => {
		await expect(
			runPreSend(requireDeleteAllConfirmation, { deleteMode: 'all' }),
		).rejects.toThrow(/Confirm Delete All/);
	});

	it('allows mode all once confirmed', async () => {
		await expect(
			runPreSend(requireDeleteAllConfirmation, { deleteMode: 'all', confirmDeleteAll: true }),
		).resolves.toBeDefined();
	});

	it('does not gate mode rows', async () => {
		await expect(
			runPreSend(requireDeleteAllConfirmation, { deleteMode: 'rows' }),
		).resolves.toBeDefined();
	});
});

describe('row number parsing', () => {
	it('turns the comma-separated field into integers', async () => {
		const request = await runPreSend(setDeleteRowNumbers, {
			deleteMode: 'rows',
			rowNumbers: '3, 7,12',
		});

		expect(request.body).toEqual({ row_numbers: [3, 7, 12] });
	});

	it('accepts an array from an expression unchanged', async () => {
		const request = await runPreSend(setDeleteRowNumbers, {
			deleteMode: 'rows',
			rowNumbers: [4, 9],
		});

		expect(request.body).toEqual({ row_numbers: [4, 9] });
	});

	it('keeps any body the routing table already built', async () => {
		const request = await runPreSend(
			setDeleteRowNumbers,
			{ deleteMode: 'rows', rowNumbers: '1' },
			{ url: '', body: { mode: 'rows' } },
		);

		expect(request.body).toEqual({ mode: 'rows', row_numbers: [1] });
	});

	it('rejects a non-numeric entry, naming it', async () => {
		await expect(
			runPreSend(setDeleteRowNumbers, { deleteMode: 'rows', rowNumbers: '3, seven' }),
		).rejects.toThrow(/seven/);
	});

	// Row ranks are 1-based, so 0 and negatives are not "the first row" — they are
	// a mistake that the API would answer with a 400 and no useful explanation.
	it('rejects a row number below one', async () => {
		await expect(
			runPreSend(setDeleteRowNumbers, { deleteMode: 'rows', rowNumbers: '0' }),
		).rejects.toThrow(/row number/i);
	});

	it('rejects an empty list rather than sending one', async () => {
		await expect(
			runPreSend(setDeleteRowNumbers, { deleteMode: 'rows', rowNumbers: '  ' }),
		).rejects.toThrow(/at least one row number/);
	});

	it('rejects more than the 1000 rows the API accepts', async () => {
		const tooMany = Array.from({ length: 1001 }, (_value, index) => index + 1).join(',');

		await expect(
			runPreSend(setDeleteRowNumbers, { deleteMode: 'rows', rowNumbers: tooMany }),
		).rejects.toThrow(/at most 1000/);
	});

	it('leaves the body alone for mode all', async () => {
		const request = await runPreSend(setDeleteRowNumbers, {
			deleteMode: 'all',
			rowNumbers: '3, 7',
		});

		expect(request.body).toBeUndefined();
	});
});
