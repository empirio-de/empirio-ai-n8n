import { randomUUID } from 'node:crypto';
import {
	NodeOperationError,
	type IDataObject,
	type IExecuteSingleFunctions,
	type IHttpRequestOptions,
	type INodeExecutionData,
	type PostReceiveAction,
	type PreSendAction,
} from 'n8n-workflow';

/**
 * Attach the `Idempotency-Key` header every write on the empirio REST API
 * requires.
 *
 * Uses the key entered in the node when there is one, so a workflow can make a
 * retried write collapse into a single change, and falls back to a fresh
 * random key per request otherwise.
 */
export const setIdempotencyKey: PreSendAction = async function (
	this: IExecuteSingleFunctions,
	requestOptions: IHttpRequestOptions,
): Promise<IHttpRequestOptions> {
	const provided = (this.getNodeParameter('idempotencyKey', '') as string | undefined) ?? '';
	const key = provided.trim().length > 0 ? provided.trim() : randomUUID();

	requestOptions.headers = { ...requestOptions.headers, 'Idempotency-Key': key };

	return requestOptions;
};

/**
 * Parse a JSON node parameter and place it on the request body.
 *
 * Used for the structural sections of `POST /surveys` and
 * `PATCH /surveys/{survey_id}` (questions, question operations, logic rules,
 * …), which are too deeply structured for individual UI fields. An unparseable
 * value fails the item with the offending parameter named, rather than sending
 * a malformed request.
 */
export function parseJsonIntoBody(parameterName: string, bodyProperty: string): PreSendAction {
	return async function (
		this: IExecuteSingleFunctions,
		requestOptions: IHttpRequestOptions,
	): Promise<IHttpRequestOptions> {
		const raw = this.getNodeParameter(parameterName, '') as unknown;

		if (raw === undefined || raw === null) {
			return requestOptions;
		}

		let parsed: unknown = raw;

		if (typeof raw === 'string') {
			const trimmed = raw.trim();
			if (trimmed.length === 0) {
				return requestOptions;
			}

			try {
				parsed = JSON.parse(trimmed);
			} catch (error) {
				throw new NodeOperationError(this.getNode(), error as Error, {
					message: `The "${parameterName}" parameter must contain valid JSON`,
				});
			}
		}

		requestOptions.body = {
			...((requestOptions.body as IDataObject) ?? {}),
			[bodyProperty]: parsed,
		};

		return requestOptions;
	};
}

/**
 * Fields `survey:get` drops in `simplified` output.
 *
 * `GET /surveys/{id}` returns 13 fields, two of which are whole trees: the
 * question list and the design settings. n8n's UX guidelines require an `Output`
 * parameter above ten fields precisely because this node is exposed to AI agents,
 * where handing a model an entire survey definition burns context for no gain.
 * Everything else is a scalar or a URL and stays.
 */
const SURVEY_HEAVY_FIELDS = ['questions', 'design_settings'] as const;

/** Always present in `selected` output, whatever the user picked. */
const SURVEY_ALWAYS_FIELD = 'id';

/**
 * Shape a single survey according to the node's `Output` parameter.
 *
 * `raw` passes the payload through, `simplified` drops the two heavy trees, and
 * `selected` keeps only the chosen fields plus the ID — the guidelines require
 * the identifier to survive so a downstream step can still address the record.
 */
export const applySurveyOutputSelection: PostReceiveAction = async function (
	this: IExecuteSingleFunctions,
	items: INodeExecutionData[],
): Promise<INodeExecutionData[]> {
	const output = this.getNodeParameter('output', 'simplified') as string;

	if (output === 'raw') {
		return items;
	}

	if (output === 'selected') {
		const selected = this.getNodeParameter('outputFields', []) as string[];
		const keep = new Set([SURVEY_ALWAYS_FIELD, ...selected]);

		return items.map((item) => ({
			...item,
			json: Object.fromEntries(
				Object.entries(item.json as IDataObject).filter(([key]) => keep.has(key)),
			),
		}));
	}

	return items.map((item) => ({
		...item,
		json: Object.fromEntries(
			Object.entries(item.json as IDataObject).filter(
				([key]) => !SURVEY_HEAVY_FIELDS.includes(key as (typeof SURVEY_HEAVY_FIELDS)[number]),
			),
		),
	}));
};

/** Upper bound the API enforces on one `mode: "rows"` delete request. */
const MAX_DELETE_ROW_NUMBERS = 1000;

/**
 * Turn the comma-separated `Row Numbers` field into the integer array
 * `DELETE /surveys/{survey_id}/responses` expects for `mode: "rows"`.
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
	const mode = this.getNodeParameter('deleteMode', 'rows') as string;
	if (mode !== 'rows') {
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
					'Row numbers are the whole numbers from the `row_no` field of Get Many, counted from 1. Separate several with commas.',
			});
		}
		return parsed;
	});

	if (rowNumbers.length === 0) {
		throw new NodeOperationError(this.getNode(), 'No row numbers given', {
			message: 'Deleting selected rows needs at least one row number',
			description:
				'Enter the `row_no` values you want removed, or switch Delete Mode to "All Responses".',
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

/**
 * Refuse a `mode: "all"` delete unless the node explicitly confirms it.
 *
 * The API has no such gate — this one exists because the node is exposed to n8n
 * AI agents (`usableAsTool: true`), where "delete every response of this survey"
 * is otherwise one plausible-looking tool call away, with no undo. The
 * confirmation is a node parameter rather than a prompt, so an agent cannot
 * satisfy it by rewording its request; a human has to have set it while
 * building the workflow.
 */
export const requireDeleteAllConfirmation: PreSendAction = async function (
	this: IExecuteSingleFunctions,
	requestOptions: IHttpRequestOptions,
): Promise<IHttpRequestOptions> {
	const mode = this.getNodeParameter('deleteMode', 'rows') as string;
	if (mode !== 'all') {
		return requestOptions;
	}

	const confirmed = this.getNodeParameter('confirmDeleteAll', false) as boolean;
	if (!confirmed) {
		throw new NodeOperationError(this.getNode(), 'Delete All not confirmed', {
			message: 'Deleting all responses requires the "Confirm Delete All" toggle',
			description:
				'This removes every response of the survey and cannot be undone. Switch the toggle on in the node to allow it, or use Delete Mode "Selected Rows".',
		});
	}

	return requestOptions;
};
