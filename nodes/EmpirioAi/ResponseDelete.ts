// Response deletion: response IDs or row numbers checked and placed on the delete request body.
import {
	NodeOperationError,
	type IDataObject,
	type IExecuteSingleFunctions,
	type IHttpRequestOptions,
	type PreSendAction,
} from 'n8n-workflow';

import { describeValue } from '../shared/parameters';

/** Upper bound the API enforces on one `selection: "rows"` delete request. */
const MAX_DELETE_ROW_NUMBERS = 1000;

/** Upper bound the API enforces on one `selection: "ids"` delete request. */
const MAX_DELETE_RESPONSE_IDS = 1000;

/**
 * Shape of the `response_id` every read surface hands out — the trigger item,
 * `Get Many` and the JSON export alike.
 *
 * A prefix plus 22 base64url characters. Mirrors
 * `PUBLIC_PARTICIPATION_ID_PATTERN` in
 * `server/platform/_core/contracts/responses.ts`, so a value the API would
 * refuse by naming a regular expression is refused here by naming the field and
 * the value instead.
 */
export const RESPONSE_ID_PATTERN = /^(?:resp|part)_[A-Za-z0-9_-]{22}$/;

/** The three values `Delete Mode` may hold, as the API names them. */
type DeleteMode = 'ids' | 'rows' | 'all';

/**
 * Read `Delete Mode`, refusing anything that is not one of its three options.
 *
 * The guards on `response:delete` are written as "this mode is not mine,
 * pass" — the row parser only looks at `rows`, the id parser only at `ids` —
 * which is safe exactly as long as there is no fourth value. An expression on the field produces one: `Delete Mode` is a
 * dropdown, but an expression is evaluated all the same, and one that resolved
 * to nothing put `{"selection": null}` on the wire past *both* guards that existed
 * then. The API refused that request, so nothing was destroyed; the point is
 * that no guard was consulted, and the next value that slips through may not be
 * one the API refuses.
 *
 * Reading the mode through here rather than adding a fourth preSend keeps the
 * guards independent of the order they run in: whichever is reached first
 * refuses the value, and none can be reached with a mode it does not
 * understand.
 */
function readDeleteMode(context: IExecuteSingleFunctions): DeleteMode {
	// The accessor fallback and the field definition share one default so the
	// editor and runtime cannot disagree about an omitted optional value.
	const raw = context.getNodeParameter('selection', 'ids') as unknown;
	if (raw === 'ids' || raw === 'rows' || raw === 'all') return raw;

	throw new NodeOperationError(context.getNode(), 'Unknown delete mode', {
		// Through `describeValue`, like every other refusal in the package.
		// `String(raw)` rendered `["all"]` as the bare word `all`, which reads as a
		// contradiction — `all` *is* one of the values the same sentence lists —
		// and rendered an object as `[object Object]`.
		message: `"Delete Mode" has to be "Response IDs", "Selected Rows" or "All Responses", not ${describeValue(raw)}`,
		description:
			'The field is a fixed choice, and the node\u2019s safeguards are written against those three values: "All Responses" deletes every response of the survey, "Selected Rows" needs a row list, and "Response IDs" needs a list of `resp_\u2026` / `part_\u2026` values. A value that is none of them answers to none of them, so it is refused here. Pick the mode in the dropdown instead of computing it.',
	});
}

/**
 * Turn the comma-separated `Response IDs` field into the string array
 * `DELETE /surveys/{survey_id}/responses` expects for `selection: "ids"`.
 *
 * This is the selector to prefer, and the reason is not style. A `row_number` is a
 * *rank*, resolved against the live response set at the moment of the call, so
 * a response arriving between the list and the delete shifts every rank by one
 * — two deletes both naming `row_numbers: [1]` were measured removing two
 * different participations inside a single execution. A `response_id` names one
 * participation for the whole of its life, which is also what makes the
 * operation safe to retry: an id whose participation is already gone comes back
 * under `already_deleted_response_ids` and answers `deleted_count: 0`, instead
 * of the delete moving on to somebody else\u2019s data.
 *
 * It matters more on this host than on any other: the trigger\u2019s own item hands
 * the author a `response_id`, so *trigger \u2192 decide \u2192 delete that response* is
 * the most obvious workflow in the package, and it could not be expressed at
 * all while `rows` was the only selector.
 *
 * The shape is checked locally for the same reason row numbers are: the API
 * refuses a malformed id by naming a regular expression, this refusal names the
 * value the author typed. A row number pasted into this field is the mistake
 * that having two selectors invites.
 */
export const setDeleteResponseIds: PreSendAction = async function (
	this: IExecuteSingleFunctions,
	requestOptions: IHttpRequestOptions,
): Promise<IHttpRequestOptions> {
	if (readDeleteMode(this) !== 'ids') {
		return requestOptions;
	}

	const raw = this.getNodeParameter('responseIds', '') as unknown;
	const values = Array.isArray(raw)
		? raw
		: String(raw ?? '')
				.split(',')
				.map((part) => part.trim())
				.filter((part) => part.length > 0);

	const responseIds = values.map((value) => {
		const id = typeof value === 'string' ? value.trim() : '';
		if (!RESPONSE_ID_PATTERN.test(id)) {
			throw new NodeOperationError(this.getNode(), 'Invalid response ID', {
				message: `${describeValue(value)} is not a response ID`,
				description:
					'A response ID is the `response_id` a read surface returned \u2014 the trigger item, Get Many, or a JSON export \u2014 and looks like `resp_wjTx0wZNwvjATA2vqQHpuA` or `part_jSh1yYC83FWbZ5by4cz4bg`. Separate several with commas. Row numbers belong in Delete Mode "Selected Rows" instead.',
			});
		}
		return id;
	});

	if (responseIds.length === 0) {
		throw new NodeOperationError(this.getNode(), 'No response IDs given', {
			message: 'Deleting by ID needs at least one response ID',
			description:
				'Enter the `response_id` values you want removed \u2014 the trigger item carries one, and so does every row of Get Many \u2014 or switch Delete Mode to "Selected Rows" or "All Responses". Nothing was deleted.',
		});
	}

	if (responseIds.length > MAX_DELETE_RESPONSE_IDS) {
		throw new NodeOperationError(this.getNode(), 'Too many response IDs', {
			message: `A single delete takes at most ${MAX_DELETE_RESPONSE_IDS} response IDs, got ${responseIds.length}`,
			description: 'Split the list across several executions.',
		});
	}

	requestOptions.body = {
		...((requestOptions.body as IDataObject) ?? {}),
		response_ids: responseIds,
	};

	return requestOptions;
};

/**
 * Turn the comma-separated `Row Numbers` field into the integer array
 * `DELETE /surveys/{survey_id}/responses` expects for `selection: "rows"`.
 *
 * A declarative `send` cannot do this: the API wants `[3, 7, 12]` and the field
 * yields `"3, 7, 12"`. Parsing here rather than asking the workflow author for
 * an expression keeps the common case typeable, and it lets a bad value fail
 * the item with a readable message instead of the API answering 400.
 */
export const setDeleteRowNumbers: PreSendAction = async function (
	this: IExecuteSingleFunctions,
	requestOptions: IHttpRequestOptions,
): Promise<IHttpRequestOptions> {
	if (readDeleteMode(this) !== 'rows') {
		return requestOptions;
	}

	const raw = this.getNodeParameter('rowNumbers', '') as unknown;
	const values = Array.isArray(raw)
		? raw
		: String(raw ?? '')
				.split(',')
				.map((part) => part.trim())
				.filter((part) => part.length > 0);

	const rowNumbers = values.map((value) => {
		const parsed = Number(value);
		if (!Number.isInteger(parsed) || parsed < 1) {
			throw new NodeOperationError(this.getNode(), 'Invalid row number', {
				message: `"${String(value)}" is not a row number`,
				description:
					'Row numbers are the whole numbers from the `row_number` field of Get Many, counted from 1. Separate several with commas.',
			});
		}
		return parsed;
	});

	if (rowNumbers.length === 0) {
		throw new NodeOperationError(this.getNode(), 'No row numbers given', {
			message: 'Deleting selected rows needs at least one row number',
			description:
				'Enter the `row_number` values you want removed, or switch Delete Mode to "All Responses".',
		});
	}

	if (rowNumbers.length > MAX_DELETE_ROW_NUMBERS) {
		throw new NodeOperationError(this.getNode(), 'Too many row numbers', {
			message: `A single delete takes at most ${MAX_DELETE_ROW_NUMBERS} row numbers, got ${rowNumbers.length}`,
			description: 'Split the list across several executions.',
		});
	}

	requestOptions.body = {
		...((requestOptions.body as IDataObject) ?? {}),
		row_numbers: rowNumbers,
	};

	return requestOptions;
};
