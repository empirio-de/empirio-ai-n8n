import { describe, expect, it } from 'vitest';
import type { IHttpRequestOptions, INodePropertyOptions } from 'n8n-workflow';

import { EmpirioAi } from '../nodes/EmpirioAi/EmpirioAi.node';
import {
	setDeleteResponseIds,
	setDeleteRowNumbers,
	setIdempotencyKey,
} from '../nodes/EmpirioAi/GenericFunctions';
import { createMockContext, findOperation, outputActions, resolveRequest, visibleFields } from './helpers';

/**
 * `response:delete` is the only operation in the node that destroys data. It
 * carries no confirmation toggle any more — an automation runs unattended and
 * its author answers for what it deletes — so what is pinned here is that the
 * selectors still cannot be routed past: a row list must arrive as integers,
 * and a mode the dropdown never offered must be refused rather than ignored.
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

	it('runs the selector parsers before the idempotency key', () => {
		const preSend = findOperation(properties, 'response', 'delete').routing?.send?.preSend;

		expect(preSend).toEqual([
			setDeleteResponseIds,
			setDeleteRowNumbers,
			setIdempotencyKey,
		]);
	});

	it('offers the row list only for mode rows', () => {
		const names = (selection: string) =>
			visibleFields(properties, { resource: 'response', operation: 'delete', selection }).map(
				(field) => field.name,
			);

		expect(names('rows')).toContain('rowNumbers');
		expect(names('all')).not.toContain('rowNumbers');
	});

	/**
	 * The answer to `mode: "ids"` carries two keys the other two modes never
	 * send — `unresolved_response_ids` and `already_deleted_response_ids` — and
	 * they are the whole reason the selector is safe to retry. A `postReceive`
	 * narrowed past the envelope root would drop them, which is exactly what
	 * `Get Aggregates` used to do to `unresolved_question_ids`.
	 */
	it('unwraps only the envelope, so the id report reaches the item', async () => {
		const postReceive = outputActions(findOperation(properties, 'response', 'delete'));

		expect(postReceive).toEqual([{ type: 'rootProperty', properties: { property: 'data' } }]);
	});
});

/**
 * `mode: "ids"` names each participation by the `resp_…` / `part_…` value every
 * read surface — the trigger item included — hands out as `response_id`.
 *
 * It exists because `mode: "rows"` cannot be made safe: a row number is a rank
 * resolved against the live set at the moment of the call, so a response
 * arriving between the list and the delete shifts every rank by one. Two
 * deletes both saying `row_numbers: [1]` were measured removing two *different*
 * participations inside one execution.
 */
describe('response:delete — mode ids', () => {
	it('offers the id selector next to the two existing ones', () => {
		const field = properties.find((candidate) => candidate.name === 'selection');
		const values = ((field?.options ?? []) as INodePropertyOptions[]).map(
			(option) => option.value,
		);

		expect(values).toContain('ids');
		// The two shipped values keep working and keep their meaning.
		expect(values).toContain('rows');
		expect(values).toContain('all');
	});

	/** `ids` is the safe default; row-based deletion is a deliberate opt-in. */
	it('starts a node on the selector that cannot delete what it did not name', () => {
		const field = properties.find((candidate) => candidate.name === 'selection');

		expect(field?.default).toBe('ids');
	});

	it('shows the id list only for mode ids', () => {
		const names = (selection: string) =>
			visibleFields(properties, { resource: 'response', operation: 'delete', selection }).map(
				(field) => field.name,
			);

		expect(names('ids')).toContain('responseIds');
		expect(names('ids')).not.toContain('rowNumbers');
		expect(names('rows')).not.toContain('responseIds');
		expect(names('all')).not.toContain('responseIds');
	});

	it('turns the comma-separated field into the response_ids array', async () => {
		const request = await runPreSend(setDeleteResponseIds, {
			selection: 'ids',
			responseIds: 'resp_wjTx0wZNwvjATA2vqQHpuA, part_jSh1yYC83FWbZ5by4cz4bg',
		});

		expect(request.body).toEqual({
			response_ids: ['resp_wjTx0wZNwvjATA2vqQHpuA', 'part_jSh1yYC83FWbZ5by4cz4bg'],
		});
	});

	it('accepts an array from an expression unchanged', async () => {
		const request = await runPreSend(setDeleteResponseIds, {
			selection: 'ids',
			responseIds: ['resp_wjTx0wZNwvjATA2vqQHpuA'],
		});

		expect(request.body).toEqual({ response_ids: ['resp_wjTx0wZNwvjATA2vqQHpuA'] });
	});

	it('keeps any body the routing table already built', async () => {
		const request = await runPreSend(
			setDeleteResponseIds,
			{ selection: 'ids', responseIds: 'resp_wjTx0wZNwvjATA2vqQHpuA' },
			{ url: '', body: { mode: 'ids' } },
		);

		expect(request.body).toEqual({
			mode: 'ids',
			response_ids: ['resp_wjTx0wZNwvjATA2vqQHpuA'],
		});
	});

	// A row number typed into the id field is the mistake the two selectors
	// invite, and the API's own refusal names a regex rather than the field.
	it('refuses a value that is not a response ID, naming it', async () => {
		await expect(
			runPreSend(setDeleteResponseIds, { selection: 'ids', responseIds: '3, 7' }),
		).rejects.toThrow(/"3"/);
		await expect(
			runPreSend(setDeleteResponseIds, {
				selection: 'ids',
				responseIds: 'resp_tooshort',
			}),
		).rejects.toThrow(/resp_tooshort/);
	});

	it('refuses an empty list rather than sending one', async () => {
		await expect(
			runPreSend(setDeleteResponseIds, { selection: 'ids', responseIds: '  ' }),
		).rejects.toThrow(/at least one response/i);
	});

	it('refuses more than the 1000 ids the API accepts', async () => {
		const tooMany = Array.from(
			{ length: 1001 },
			(_value, index) => `resp_${String(index).padStart(22, 'a')}`,
		).join(',');

		await expect(
			runPreSend(setDeleteResponseIds, { selection: 'ids', responseIds: tooMany }),
		).rejects.toThrow(/at most 1000/);
	});

	it('leaves the body alone for the other two modes', async () => {
		for (const selection of ['rows', 'all']) {
			const request = await runPreSend(setDeleteResponseIds, {
				selection,
				responseIds: 'resp_wjTx0wZNwvjATA2vqQHpuA',
			});

			expect(request.body).toBeUndefined();
		}
	});

	// Both parsers are written as "not my mode, pass on", so each one has to
	// recognise the third value or the mode routes past both.
	it('does not send row numbers in id mode', async () => {
		await expect(
			runPreSend(setDeleteRowNumbers, { selection: 'ids', rowNumbers: '3' }),
		).resolves.toEqual({ url: '' });
	});

	/**
	 * The one property that makes this selector worth preferring has to be
	 * findable without leaving the node: which selector survives a retry, and
	 * why the other does not.
	 */
	it('says in the field text which selector is safe to retry and why', () => {
		const field = properties.find((candidate) => candidate.name === 'selection');
		const options = (field?.options ?? []) as INodePropertyOptions[];
		const ids = options.find((option) => option.value === 'ids');
		const rows = options.find((option) => option.value === 'rows');
		const responseIds = properties.find((candidate) => candidate.name === 'responseIds');

		expect(`${field?.description ?? ''} ${ids?.description ?? ''}`).toMatch(/retr/i);
		expect(`${field?.description ?? ''} ${rows?.description ?? ''}`).toMatch(/rank|shift|rac/i);
		expect(responseIds?.description ?? '').toMatch(/unresolved_response_ids/);
		expect(responseIds?.description ?? '').toMatch(/already_deleted_response_ids/);
	});
});

describe('delete mode', () => {
	/**
	 * Both parsers are written as "not my mode, pass on": the row parser
	 * looks only at `rows`, the id parser only at `ids`. That is safe exactly
	 * as long as there is no fourth value — and an
	 * expression on the dropdown produces one. `Delete Mode` set to an
	 * expression that resolved to nothing put `{"mode": null}` on the wire past
	 * every guard that existed then. The API refused the request, so nothing was
	 * destroyed; the point is that no safeguard was consulted on the way there.
	 */
	it('refuses a mode the dropdown does not offer, in both parsers', async () => {
		for (const mode of [null, undefined, '', 'ALL', 'everything', 0, true]) {
			await expect(
				runPreSend(setDeleteRowNumbers, { selection: mode, rowNumbers: '3' }),
				`row parser accepted ${String(mode)}`,
			).rejects.toThrow(/Delete Mode/);

			await expect(
				runPreSend(setDeleteResponseIds, {
					selection: mode,
					responseIds: 'resp_wjTx0wZNwvjATA2vqQHpuA',
				}),
				`id parser accepted ${String(mode)}`,
			).rejects.toThrow(/Delete Mode/);
		}
	});

	it('offers no expression editor, which is a guard-rail and not an access control', () => {
		// `noDataExpression` is the design-time half: n8n suppresses both the
		// expression editor and the "let the model fill this in" affordance for a
		// parameter that disallows expressions. It stops the field being *typed*
		// into as an expression; it does not stop the field being published to a
		// model. A workflow whose stored parameters already hold `$fromAI(...)` —
		// imported, hand-written, or built through the API — still lists
		// `selection` in the tool schema, and a `tools/call` naming it was
		// measured putting a real delete on the wire. The runtime guard above is
		// the safeguard; this only keeps the mode from being computed.
		const field = properties.find((candidate) => candidate.name === 'selection');

		expect(field?.noDataExpression).toBe(true);
	});
});

describe('row number parsing', () => {
	it('turns the comma-separated field into integers', async () => {
		const request = await runPreSend(setDeleteRowNumbers, {
			selection: 'rows',
			rowNumbers: '3, 7,12',
		});

		expect(request.body).toEqual({ row_numbers: [3, 7, 12] });
	});

	it('accepts an array from an expression unchanged', async () => {
		const request = await runPreSend(setDeleteRowNumbers, {
			selection: 'rows',
			rowNumbers: [4, 9],
		});

		expect(request.body).toEqual({ row_numbers: [4, 9] });
	});

	it('keeps any body the routing table already built', async () => {
		const request = await runPreSend(
			setDeleteRowNumbers,
			{ selection: 'rows', rowNumbers: '1' },
			{ url: '', body: { mode: 'rows' } },
		);

		expect(request.body).toEqual({ mode: 'rows', row_numbers: [1] });
	});

	it('rejects a non-numeric entry, naming it', async () => {
		await expect(
			runPreSend(setDeleteRowNumbers, { selection: 'rows', rowNumbers: '3, seven' }),
		).rejects.toThrow(/seven/);
	});

	// Row ranks are 1-based, so 0 and negatives are not "the first row" — they are
	// a mistake that the API would answer with a 400 and no useful explanation.
	it('rejects a row number below one', async () => {
		await expect(
			runPreSend(setDeleteRowNumbers, { selection: 'rows', rowNumbers: '0' }),
		).rejects.toThrow(/row number/i);
	});

	it('rejects an empty list rather than sending one', async () => {
		await expect(
			runPreSend(setDeleteRowNumbers, { selection: 'rows', rowNumbers: '  ' }),
		).rejects.toThrow(/at least one row number/);
	});

	it('rejects more than the 1000 rows the API accepts', async () => {
		const tooMany = Array.from({ length: 1001 }, (_value, index) => index + 1).join(',');

		await expect(
			runPreSend(setDeleteRowNumbers, { selection: 'rows', rowNumbers: tooMany }),
		).rejects.toThrow(/at most 1000/);
	});

	it('leaves the body alone for mode all', async () => {
		const request = await runPreSend(setDeleteRowNumbers, {
			selection: 'all',
			rowNumbers: '3, 7',
		});

		expect(request.body).toBeUndefined();
	});
});
