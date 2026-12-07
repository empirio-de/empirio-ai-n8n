// The one Answer Filters builder: Question + Match + Answer rows, used by both exports, Get
// Aggregates, Get Stats and the results link filter of Survey → Update.
import {
	NodeOperationError,
	type IDataObject,
	type IDisplayOptions,
	type IExecuteSingleFunctions,
	type IHttpRequestOptions,
	type INodeProperties,
	type PreSendAction,
} from 'n8n-workflow';

import { describeValue } from '../shared/parameters';
import { empirioApiRequest, toSurveyId } from '../shared/transport';

/** Where the rows filter: the response reads and exports, or a results share link. */
export type AnswerFilterTarget = 'responses' | 'resultsLink';

/**
 * Question types a results share link refuses as a filter: their answers are
 * personal data the link never shows. Its question dropdown leaves them out.
 * `privacy-consent` and `consent` are legacy privacy types the API refuses too.
 */
export const RESULTS_LINK_EXCLUDED_TYPES = new Set(['email', 'phone', 'privacy', 'privacy-consent', 'consent']);

/**
 * The repeatable Question / Match / Answer rows.
 *
 * Each `filter` row carries `questionId`, `match` and `answer`; `match`
 * defaults to "Has This Answer".
 *
 * `answer` shows only for "Has This Answer". It sits beside `match` in the same
 * row, which is the one place n8n can resolve a condition inside a
 * fixedCollection.
 *
 * Inside a collection (the results link filter) the field takes no
 * `displayOptions`.
 */
export function answerFiltersField(
	displayOptions: IDisplayOptions | undefined,
	description: string,
	target: AnswerFilterTarget = 'responses',
): INodeProperties {
	const resultsLink = target === 'resultsLink';
	return {
		displayName: 'Answer Filters',
		name: 'answerFilters',
		type: 'fixedCollection',
		typeOptions: { multipleValues: true, sortable: true },
		placeholder: 'Add Filter',
		default: {},
		...(displayOptions ? { displayOptions } : {}),
		description,
		options: [
			{
				name: 'filter',
				displayName: 'Filter',
				values: [
					{
						displayName: 'Question Name or ID',
						name: 'questionId',
						type: 'options',
						typeOptions: {
							loadOptionsDependsOn: ['surveyId.value'],
							loadOptionsMethod: resultsLink ? 'getResultsLinkFilterQuestions' : 'getQuestions',
						},
						default: '',
						required: true,
						description: resultsLink
							? 'The question to filter on, from the **published** definition — a draft-only question has no answers to filter. Email, phone and privacy questions cannot filter a results link and are not listed; a file upload question filters only with Is Answered or Is Unanswered. Choose from the list, or specify an ID using an <a href="https://docs.n8n.io/code/expressions/">expression</a>.'
							: 'The question to filter on, from the **published** definition — a draft-only question has no answers to filter. Choose from the list, or specify an ID using an <a href="https://docs.n8n.io/code/expressions/">expression</a>.',
					},
					{
						displayName: 'Match',
						name: 'match',
						type: 'options',
						default: 'answer',
						options: [
							{
								name: 'Has This Answer',
								value: 'answer',
								description: 'Responses that gave the answer below',
							},
							{
								name: 'Is Answered',
								value: 'answered',
								description: 'Responses that answered the question at all',
							},
							{
								name: 'Is Unanswered',
								value: 'unanswered',
								description: 'Responses that skipped the question, or never saw it',
							},
						],
						description: 'Which responses this row keeps',
					},
					{
						displayName: 'Answer',
						name: 'answer',
						type: 'string',
						default: '',
						required: true,
						displayOptions: { show: { match: ['answer'] } },
						description:
							'The answer to match: an option label or option ID for a choice question, a number for rating, scale, NPS, thumbs and number questions, true or false for yes/no and privacy, a {"row_id": "column_id"} object for a matrix, and a slot as YYYY-MM-DDTHH:MM (or YYYY-MM-DD for whole days) for appointment booking and scheduling poll questions. For multiple-choice, image-multiple-choice, ranking and scheduling-poll, a JSON array requires every listed value to be present. On those question types, use a JSON-quoted string such as "[Other]" for a literal label starting with [ or a quote. Scalar text and single-choice labels are literal. Numeric answers must be finite; matrix objects need nonempty row and column IDs. Invalid answer shapes are refused.',
					},
				],
			},
		],
	};
}

const NUMERIC_ANSWER_TYPES = new Set(['rating', 'scale', 'nps', 'thumbs', 'number']);
const BOOLEAN_ANSWER_TYPES = new Set(['yes-no', 'privacy']);
// These are the array-answer types normalized by the API's response selection.
// A scheduling poll answer is a list of slots, so a JSON array of slots matches all of them.
const ARRAY_ANSWER_TYPES = new Set(['multiple-choice', 'ranking', 'image-multiple-choice', 'scheduling-poll']);

const MATCH_VALUES = ['answer', 'answered', 'unanswered'] as const;
type Match = (typeof MATCH_VALUES)[number];

interface AnswerFilterEntry {
	questionId: string;
	match: Match;
	answer?: unknown;
}

function isFilterObject(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Convert form text using the published type, then validate the resulting shape. */
function coerceFilterAnswer(
	context: IExecuteSingleFunctions,
	answer: unknown,
	index: number,
	type: string | undefined,
): unknown {
	const fail = (expected: string): never => {
		throw new NodeOperationError(context.getNode(), 'Answer Filters: invalid answer', {
			message: `Filter ${index + 1}${type ? ` names a ${type} question` : ''}, whose answer ${expected}`,
			description: `Received ${describeValue(answer)}.`,
		});
	};
	const parseJson = (text: string): unknown => {
		try {
			return JSON.parse(text);
		} catch {
			throw new NodeOperationError(context.getNode(), 'Answer Filters: answer is not JSON', {
				message: `The answer of filter ${index + 1} does not parse as JSON`,
				description:
					'Check its syntax. For a literal choice label starting with [ or a quote, use a JSON-quoted string, for example "[Other]".',
			});
		}
	};

	let value = answer;
	if (type && NUMERIC_ANSWER_TYPES.has(type)) {
		if (typeof value === 'string' && value.trim() !== '') value = Number(value.trim());
		if (typeof value !== 'number' || !Number.isFinite(value))
			fail('is a number that must be finite');
		return value;
	}
	if (type && BOOLEAN_ANSWER_TYPES.has(type)) {
		if (typeof value === 'string') {
			const lower = value.trim().toLowerCase();
			if (lower === 'true') value = true;
			else if (lower === 'false') value = false;
		}
		if (typeof value !== 'boolean') fail('is true or false');
		return value;
	}
	if (type === 'matrix') {
		if (typeof value === 'string' && value.trim().startsWith('{')) value = parseJson(value.trim());
		if (
			!isFilterObject(value) ||
			Object.keys(value).length === 0 ||
			!Object.entries(value).every(
				([row, column]) => row.trim() !== '' && typeof column === 'string' && column.trim() !== '',
			)
		) {
			fail('is a nonempty {"row_id": "column_id"} object');
		}
		return value;
	}
	if (type && ARRAY_ANSWER_TYPES.has(type)) {
		if (typeof value === 'string') {
			const trimmed = value.trim();
			if (trimmed.startsWith('[') || trimmed.startsWith('"')) value = parseJson(trimmed);
		}
		if (typeof value === 'string' && value.trim() !== '') return value;
		if (
			Array.isArray(value) &&
			value.length > 0 &&
			value.every((entry) => typeof entry === 'string' && entry.trim() !== '')
		)
			return value;
		fail('is a nonempty choice label or an array of nonempty choice labels');
	}
	// Scalar text and choice answers are literal, including JSON-looking text.
	if (type !== undefined) {
		if (typeof value !== 'string') fail('is a string');
		return value;
	}
	// Unknown questions still need a representable answer value.
	// Unknown string answers remain literal.
	if (typeof value === 'string' || typeof value === 'boolean') return value;
	if (typeof value === 'number' && Number.isFinite(value)) return value;
	if (
		Array.isArray(value) &&
		value.length > 0 &&
		value.every((entry) => typeof entry === 'string' && entry.trim() !== '')
	)
		return value;
	if (
		isFilterObject(value) &&
		Object.keys(value).length > 0 &&
		Object.entries(value).every(
			([row, column]) => row.trim() !== '' && typeof column === 'string' && column.trim() !== '',
		)
	)
		return value;
	return fail('must be a finite scalar, a nonempty string array, or a nonempty matrix object');
}

/**
 * Read the Answer Filters rows into the contract's `answer_filters` list, or
 * `undefined` when there are none.
 *
 * Every configured row is checked, including answers supplied as typed
 * expression values, and an answer is converted to the shape its published
 * question needs. A "Has This Answer" row without an answer is refused rather
 * than dropped, because a filter that vanishes widens the result in silence.
 *
 * `max` is the limit of the operation: 200 for exports, share links, aggregates and stats.
 * `path` is where the rows sit, and a results link (`target`) also refuses the
 * rows the API refuses there: an email, phone or privacy question, and an
 * answer on a file upload question.
 */
export async function readAnswerFilters(
	context: IExecuteSingleFunctions,
	max: number,
	{ path = 'answerFilters', target = 'responses' }: { path?: string; target?: AnswerFilterTarget } = {},
): Promise<IDataObject[] | undefined> {
	const resultsLink = target === 'resultsLink';
	const collection: unknown = context.getNodeParameter(path, {});
	const invalid = (message: string): never => {
		throw new NodeOperationError(context.getNode(), 'Answer Filters: invalid rows', { message });
	};
	if (!isFilterObject(collection) || Object.keys(collection).some((key) => key !== 'filter')) {
		invalid('Answer Filters must be an object containing only the filter row list');
	}
	const rows = (collection as Record<string, unknown>).filter;
	if (rows === undefined && !Object.prototype.hasOwnProperty.call(collection, 'filter'))
		return undefined;
	if (!Array.isArray(rows)) invalid('Answer Filters: filter must be an array of rows');

	const filled: AnswerFilterEntry[] = [];
	for (const [index, row] of (rows as unknown[]).entries()) {
		if (
			!isFilterObject(row) ||
			Object.keys(row).some((key) => !['questionId', 'match', 'answer'].includes(key))
		) {
			invalid(`Filter ${index + 1} must contain only questionId, match and answer`);
		}
		const entry = row as Record<string, unknown>;
		if (typeof entry.questionId !== 'string' || entry.questionId.trim() === '') {
			invalid(`Filter ${index + 1} names no question`);
		}
		const match = entry.match ?? 'answer';
		if (typeof match !== 'string' || !(MATCH_VALUES as readonly string[]).includes(match)) {
			invalid(
				`Filter ${index + 1}: "Match" has to be "Has This Answer", "Is Answered" or "Is Unanswered", not ${describeValue(match)}`,
			);
		}
		if (match === 'answer' && (entry.answer === undefined || entry.answer === null))
			invalid(`Filter ${index + 1} has no answer`);
		filled.push({
			questionId: (entry.questionId as string).trim(),
			match: match as Match,
			answer: entry.answer,
		});
	}
	if (filled.length === 0) return undefined;

	if (filled.length > max) {
		throw new NodeOperationError(context.getNode(), 'Answer Filters: too many filters', {
			message: `Answer Filters holds ${filled.length} rows; this operation takes at most ${max}`,
		});
	}

	// The published definition is read only when a row carries an answer whose
	// shape depends on its question type, or for a results link, which refuses
	// some question types whatever the row matches. Presence rows need no conversion.
	let types = new Map<string, string | undefined>();
	if (resultsLink || filled.some((row) => row.match === 'answer')) {
		const surveyId = toSurveyId(
			context,
			context.getNodeParameter('surveyId', undefined, { extractValue: true }),
		);
		const survey = await empirioApiRequest.call(context, 'GET', `/surveys/${surveyId}`);
		const published = survey.published as
			{ questions?: Array<{ question_id?: string; type?: string }> } | null | undefined;
		types = new Map(
			(published?.questions ?? [])
				.filter((question): question is { question_id: string; type?: string } =>
					Boolean(question.question_id),
				)
				.map((question) => [question.question_id, question.type]),
		);
	}

	if (resultsLink) {
		for (const [index, row] of filled.entries()) {
			const type = types.get(row.questionId);
			if (type !== undefined && RESULTS_LINK_EXCLUDED_TYPES.has(type)) {
				throw new NodeOperationError(context.getNode(), 'Answer Filters: personal question', {
					message: `Filter ${index + 1} names a ${type} question. Email, phone and privacy questions cannot filter a results link.`,
				});
			}
			if (type === 'file-upload' && row.match === 'answer') {
				throw new NodeOperationError(context.getNode(), 'Answer Filters: file upload question', {
					message: `Filter ${index + 1} names a file upload question, which a results link filters only with "Is Answered" or "Is Unanswered"`,
					description: 'The link shows an uploaded file only as present, so it cannot match its contents.',
				});
			}
		}
	}

	return filled.map((row, index): IDataObject =>
		row.match === 'answer'
			? {
					question_id: row.questionId,
					answer: coerceFilterAnswer(
						context,
						row.answer,
						index,
						types.get(row.questionId),
					) as IDataObject[string],
				}
			: { question_id: row.questionId, presence: row.match },
	);
}

/** Put the rows on the body as `answer_filters`, for the two exports. */
export const setAnswerFiltersIntoBody: PreSendAction = async function (
	this: IExecuteSingleFunctions,
	requestOptions: IHttpRequestOptions,
): Promise<IHttpRequestOptions> {
	const filters = await readAnswerFilters(this, 200);
	if (filters === undefined) return requestOptions;

	requestOptions.body = {
		...((requestOptions.body as IDataObject) ?? {}),
		answer_filters: filters,
	};
	return requestOptions;
};

/**
 * Put the rows on the query string as one JSON array, for Get Aggregates and
 * Get Stats. The API takes structured filters on a GET that way, because a
 * repeated parameter cannot carry an object and an answer may contain commas.
 */
export const setAnswerFiltersIntoQuery: PreSendAction = async function (
	this: IExecuteSingleFunctions,
	requestOptions: IHttpRequestOptions,
): Promise<IHttpRequestOptions> {
	const filters = await readAnswerFilters(this, 200);
	if (filters === undefined) return requestOptions;

	requestOptions.qs = { ...(requestOptions.qs ?? {}), answer_filters: JSON.stringify(filters) };
	return requestOptions;
};
