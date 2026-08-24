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

import { REQUIRED_FIELDS_BY_TYPE } from '../shared/required-fields';
import {
	ALLOWED_FIELDS_BY_TYPE,
	QUESTION_TYPE_OPTIONS,
} from './QuestionBuilder';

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

/* ------------------------------------------------------------------------- */
/*                     Question builder → API question object                */
/* ------------------------------------------------------------------------- */

/** Pull the labels out of a sortable label list (`{ entry: [{ label }] }`). */
function labelsOf(value: unknown): string[] {
	const entries = (value as IDataObject | undefined)?.entry;
	if (!Array.isArray(entries)) return [];
	return entries
		.map((entry) => String((entry as IDataObject).label ?? '').trim())
		.filter((label) => label.length > 0);
}

/**
 * Turn one builder entry into the question object the API expects.
 *
 * Filtering against `ALLOWED_FIELDS_BY_TYPE` is the substance here, not a
 * nicety: the API rejects a question carrying a field its type does not support
 * (`QUESTION_UNSUPPORTED_FIELDS`), and the form always renders *some* defaults —
 * a `max` of 5 exists on every entry whether or not the chosen type takes one.
 * Sending the form's raw values would fail for most types.
 */

/**
 * How each list field is checked. The two-option minimum is stricter than the
 * API, which only demands the key be present: a closed-choice question with one
 * option is a bug in the workflow, not a survey.
 */
const LIST_RULES: Record<string, { min: number; message: string; hint?: string }> = {
	options: {
		min: 2,
		message: 'needs at least two answer options',
		hint: 'Add them under "Answer Options", one entry per choice.',
	},
	matrixRows: { min: 1, message: 'needs at least one row' },
	matrixColumns: { min: 1, message: 'needs at least one column' },
};

const TEXT_RATING_HINT = 'Text ratings use columns as their rating labels.';

function questionEntryToApi(
	this: IExecuteSingleFunctions,
	entry: IDataObject,
	index: number,
): IDataObject {
	const type = String(entry.type ?? '');
	const allowed = ALLOWED_FIELDS_BY_TYPE[type];
	if (allowed === undefined) {
		throw new NodeOperationError(this.getNode(), 'Unknown question type', {
			message: `Question ${index + 1} has the unknown type "${type}"`,
		});
	}

	const label =
		QUESTION_TYPE_OPTIONS.find((option) => option.value === type)?.name ?? type;
	const fail = (message: string, description?: string): never => {
		throw new NodeOperationError(this.getNode(), 'Incomplete question', {
			message: `Question ${index + 1} (${label}): ${message}`,
			description,
		});
	};

	const text = String(entry.question ?? '').trim();
	if (text.length === 0 && type !== 'content') {
		fail('needs question text');
	}

	// Everything the form could carry, keyed by the API's own field names. The
	// allowlist below decides what survives.
	// A subtitle without `showSubtitle` is stored but never rendered — the survey
	// templates gate the line on that flag — so the two always travel together.
	const subtitle = String(entry.subtitle ?? '').trim() || undefined;

	const candidate: IDataObject = {
		question: text,
		subtitle,
		showSubtitle: subtitle === undefined ? undefined : true,
		required: entry.required === true ? true : undefined,
		options: labelsOf(entry.answerOptions),
		matrixRows: labelsOf(entry.matrixRows),
		matrixColumns: labelsOf(entry.matrixColumns),
		allowOther: entry.allowOther === true ? true : undefined,
		randomizeOptions: entry.randomizeOptions === true ? true : undefined,
		randomizeRows: entry.randomizeRows === true ? true : undefined,
		minSelections: Number(entry.minSelections) > 0 ? Number(entry.minSelections) : undefined,
		maxSelections: Number(entry.maxSelections) > 0 ? Number(entry.maxSelections) : undefined,
		max: Number(entry.max) > 0 ? Number(entry.max) : undefined,
		// `min` is deliberately never sent. The API assigns the lower bound itself
		// and rejects the key outright ("min is assigned by the server and must
		// not be sent" — server/_shared/question-schema.ts), so passing the 1 it
		// would have used anyway is not harmless: it fails the whole create.
		content: String(entry.content ?? '').trim() || undefined,
		privacyCheckboxLabel: String(entry.privacyCheckboxLabel ?? '').trim() || undefined,
	};

	const scaleMin = String(entry.scaleLabelMin ?? '').trim();
	const scaleMax = String(entry.scaleLabelMax ?? '').trim();
	if (scaleMin.length > 0 || scaleMax.length > 0) {
		candidate.scaleLabels = {
			...(scaleMin.length > 0 ? { min: scaleMin } : {}),
			...(scaleMax.length > 0 ? { max: scaleMax } : {}),
		};
	}

	for (const field of REQUIRED_FIELDS_BY_TYPE[type] ?? []) {
		if (field === 'content') {
			if (candidate.content === undefined) {
				fail(
					'needs content text',
					type === 'privacy'
						? 'Put the consent text in "Content" — it is what the respondent agrees to.'
						: undefined,
				);
			}
			continue;
		}

		const rule = LIST_RULES[field];
		if (((candidate[field] as string[]) ?? []).length < rule.min) {
			fail(rule.message, type === 'text-rating' ? TEXT_RATING_HINT : rule.hint);
		}
	}

	const question: IDataObject = { type };
	for (const field of allowed) {
		const value = candidate[field];
		if (value === undefined) continue;
		if (Array.isArray(value) && value.length === 0) continue;
		question[field] = value;
	}

	return question;
}

/**
 * Put the `questions` array of `survey:create` on the body, from whichever
 * input the node is set to.
 *
 * Both branches live in one preSend rather than one per field, so the outcome
 * never depends on which of two hidden properties n8n happens to route.
 *
 * Older workflows are not handled here but by the node's `@version` gate: n8n
 * strips undisplayed parameters before execution, so a runtime fallback could
 * never see the JSON a version-1 node stored. Version 1 defaults the selector
 * to JSON instead, which keeps those nodes on the path they were built for.
 */
export const buildQuestionsIntoBody: PreSendAction = async function (
	this: IExecuteSingleFunctions,
	requestOptions: IHttpRequestOptions,
): Promise<IHttpRequestOptions> {
	const withQuestions = (questions: unknown): IHttpRequestOptions => {
		requestOptions.body = {
			...((requestOptions.body as IDataObject) ?? {}),
			questions,
		};
		return requestOptions;
	};

	const rawJson = String(this.getNodeParameter('questions', '') ?? '').trim();
	const parseJson = (): unknown => {
		try {
			return JSON.parse(rawJson);
		} catch (error) {
			throw new NodeOperationError(this.getNode(), error as Error, {
				message: 'The "Questions" parameter must contain valid JSON',
				description: 'Switch Questions to "Builder" to fill the form instead.',
			});
		}
	};

	if ((this.getNodeParameter('questionInput', 'builder') as string) === 'json') {
		return rawJson.length === 0 ? requestOptions : withQuestions(parseJson());
	}

	const raw = this.getNodeParameter('questionsBuilder', {}) as IDataObject;
	const entries = Array.isArray(raw.question) ? (raw.question as IDataObject[]) : [];

	if (entries.length === 0) {
		throw new NodeOperationError(this.getNode(), 'No questions', {
			message: 'A survey needs at least one question',
			description: 'Add one with the "Add Question" button, or switch Questions to JSON.',
		});
	}

	return withQuestions(entries.map((entry, index) => questionEntryToApi.call(this, entry, index)));
};

/**
 * `metadata.title` is required when `mode` is `manual`.
 *
 * Without this the request goes out and comes back with the API's own wording —
 * "metadata.title is required in manual mode." A node user has never seen that
 * path: they filled in a field labelled "Title" and have no reason to know a
 * REST API sits behind it. Catching it here keeps the message in the node's
 * vocabulary and saves a round trip that was always going to fail.
 *
 * The parameter's own `required: true` already blocks the empty-field case
 * before the run. It cannot see an expression that evaluates to an empty
 * string, which is why this stays as the backstop.
 */
export const requireTitleInManualMode: PreSendAction = async function (
	this: IExecuteSingleFunctions,
	requestOptions: IHttpRequestOptions,
): Promise<IHttpRequestOptions> {
	if ((this.getNodeParameter('mode', 'ai') as string) !== 'manual') return requestOptions;

	const title = String(this.getNodeParameter('title', '') ?? '').trim();
	if (title.length > 0) return requestOptions;

	throw new NodeOperationError(this.getNode(), 'Title is missing', {
		message: 'A survey built in Manual mode needs a title',
		description: 'Fill in the "Title" field, or switch Mode to "AI" to have one generated.',
	});
};
