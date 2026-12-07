// Response Filters: A/B test, live session, quiz score and result, and URL parameters, for the
// response reads, both exports and Get Stats.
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
import { OUTSIDE_SESSION_VALUE } from './ModeOptions';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The name grammar the API holds a captured URL parameter to. */
export const URL_PARAMETER_NAME = /^[A-Za-z][A-Za-z0-9_]{0,63}$/;

/**
 * The fields of the Response Filters collection, in the order of the results
 * tab's filter card: live sessions, quiz score and result, URL parameters, A/B
 * test groups. The dates and incomplete participations sit under Options, the
 * answers under Answer Filters.
 */
export const responseFilterOptions: INodeProperties[] = [
	{
		displayName: 'Live Session Names or IDs',
		name: 'sessionIds',
		type: 'multiOptions',
		typeOptions: { loadOptionsDependsOn: ['surveyId.value'], loadOptionsMethod: 'getLiveSessionFilters' },
		default: [],
		description:
			'Live polls only. Only responses given in these live sessions. The list offers the newest 50 sessions; "Outside Any Live Session" selects the responses given through the normal survey link. Choose from the list, or specify IDs using an <a href="https://docs.n8n.io/code/expressions/">expression</a>.',
	},
	{
		displayName: 'Minimum Score',
		name: 'scoreMin',
		type: 'number',
		default: 0,
		typeOptions: { minValue: 0 },
		description: 'Quizzes only. Only responses that scored at least this many points.',
	},
	{
		displayName: 'Maximum Score',
		name: 'scoreMax',
		type: 'number',
		default: 0,
		typeOptions: { minValue: 0 },
		description: 'Quizzes only. Only responses that scored at most this many points.',
	},
	{
		displayName: 'Passed the Quiz',
		name: 'passed',
		type: 'options',
		default: 'any',
		options: [
			{ name: 'Any', value: 'any', description: 'Do not filter by the quiz result' },
			{ name: 'Passed', value: 'yes', description: 'Only responses that reached the passing threshold' },
			{ name: 'Not Passed', value: 'no', description: 'Only responses below the passing threshold' },
		],
		description: 'Quizzes only. Only responses with this result. A quiz without a passing threshold has no result.',
	},
	{
		displayName: 'URL Parameters',
		name: 'urlParams',
		type: 'fixedCollection',
		typeOptions: { multipleValues: true },
		placeholder: 'Add URL Parameter',
		default: {},
		description:
			'Only responses whose participation link carried these exact values, for example source = newsletter. Every row has to match.',
		options: [
			{
				name: 'parameter',
				displayName: 'URL Parameter',
				values: [
					{
						displayName: 'Name',
						name: 'name',
						type: 'string',
						default: '',
						required: true,
						placeholder: 'e.g. source',
						description: 'The parameter name as it appears in the link',
					},
					{
						displayName: 'Value',
						name: 'value',
						type: 'string',
						default: '',
						required: true,
						placeholder: 'e.g. newsletter',
						description: 'The exact value the response must have captured',
					},
				],
			},
		],
	},
	{
		displayName: 'A/B Test Groups',
		name: 'abAssignment',
		type: 'fixedCollection',
		typeOptions: { multipleValues: true },
		placeholder: 'Add A/B Test Group',
		default: {},
		description:
			'Surveys with an A/B test only. Only responses assigned to these groups, one row per test (up to 3). Survey → Get reports the IDs under the A/B test settings.',
		options: [
			{
				name: 'group',
				displayName: 'A/B Test Group',
				values: [
					{
						displayName: 'Test ID',
						name: 'testId',
						type: 'string',
						default: '',
						required: true,
						placeholder: 'e.g. abt_intro',
						description: 'The ID of the A/B test',
					},
					{
						displayName: 'Group ID',
						name: 'groupId',
						type: 'string',
						default: '',
						required: true,
						placeholder: 'e.g. abg_control',
						description: 'The ID of the group in that test',
					},
				],
			},
		],
	},
	{
		displayName: 'A/B Test Differences Seen',
		name: 'abSeen',
		type: 'string',
		default: '',
		placeholder: 'e.g. abt_intro',
		description:
			"Surveys with an A/B test only. Only responses that saw the difference of these tests, i.e. reached the first page or question where the test's groups differ. Comma-separated test IDs (up to 3) as Survey → Get reports them under the A/B test settings.",
	},
];

const AB_ID = /^[A-Za-z0-9_-]{1,64}$/;

/** Turn the A/B Test Groups rows into `{testId: groupId}`. */
function readAbGroupRows(context: IExecuteSingleFunctions, raw: unknown): IDataObject | undefined {
	const rows = ((raw as IDataObject | undefined)?.group ?? []) as IDataObject[];
	if (!Array.isArray(rows) || rows.length === 0) return undefined;
	const result: IDataObject = {};
	for (const [index, row] of rows.entries()) {
		const test = typeof row.testId === 'string' ? row.testId.trim() : '';
		const group = typeof row.groupId === 'string' ? row.groupId.trim() : '';
		if (!AB_ID.test(test) || !AB_ID.test(group)) {
			throw new NodeOperationError(context.getNode(), 'A/B Test Groups: invalid row', {
				message: `A/B Test Groups row ${index + 1} needs a test ID and a group ID as Survey → Get reports them`,
			});
		}
		if (test in result) {
			throw new NodeOperationError(context.getNode(), 'A/B Test Groups: repeated test', {
				message: `A/B Test Groups names test "${test}" twice. A response belongs to one group per test.`,
			});
		}
		result[test] = group;
	}
	if (Object.keys(result).length > 3) {
		throw new NodeOperationError(context.getNode(), 'Too many A/B tests', {
			message: 'A/B Test Groups takes at most 3 tests',
		});
	}
	return result;
}

/** Turn A/B Test Differences Seen (comma-separated, or a mapped list) into test IDs. */
function readAbSeen(context: IExecuteSingleFunctions, raw: unknown): string[] | undefined {
	if (raw === undefined || raw === null || raw === '') return undefined;
	const entries = Array.isArray(raw) ? raw : String(raw).split(',');
	const tests = [...new Set(entries.map((entry) => (typeof entry === 'string' ? entry.trim() : entry)).filter((entry) => entry !== ''))];
	for (const test of tests) {
		if (typeof test !== 'string' || !AB_ID.test(test)) {
			throw new NodeOperationError(context.getNode(), 'A/B Test Differences Seen: invalid test', {
				message: `A/B Test Differences Seen contains ${describeValue(test)}, which is not a test ID as Survey → Get reports it`,
			});
		}
	}
	if (tests.length > 3) {
		throw new NodeOperationError(context.getNode(), 'Too many A/B tests', {
			message: 'A/B Test Differences Seen takes at most 3 tests',
		});
	}
	return tests.length > 0 ? (tests as string[]) : undefined;
}

/** Turn the session selection into `session_id` (one) or `session_ids` (several). */
function readSessions(context: IExecuteSingleFunctions, raw: unknown): IDataObject {
	if (raw === undefined || raw === '') return {};
	const list = Array.isArray(raw) ? raw : [raw];
	if (list.length === 0) return {};
	if (list.length > 100) {
		throw new NodeOperationError(context.getNode(), 'Too many live sessions', {
			message: `"Live Sessions" holds ${list.length} sessions. A filter takes at most 100.`,
		});
	}

	const sessions = list.map((entry) => {
		if (entry === null || entry === OUTSIDE_SESSION_VALUE) return null;
		const id = typeof entry === 'string' ? entry.trim() : entry;
		if (typeof id !== 'string' || !UUID.test(id)) {
			throw new NodeOperationError(context.getNode(), 'Not a live session', {
				message: `"Live Sessions" contains ${describeValue(entry)}, which is not a live session ID`,
				description:
					'Pick the sessions from the list, or map session IDs from Survey → Get (live_sessions). "Outside Any Live Session" stands for responses given outside every session.',
			});
		}
		return id;
	});
	const unique = [...new Set(sessions)];
	return unique.length === 1 ? { session_id: unique[0] } : { session_ids: unique };
}

/** Read the URL Parameters rows into the `{ name: value }` object the API matches against. */
export function readUrlParameterRows(
	context: IExecuteSingleFunctions,
	raw: unknown,
	label: string,
): IDataObject | undefined {
	const rows = (raw as IDataObject | undefined)?.parameter;
	if (!Array.isArray(rows) || rows.length === 0) return undefined;

	const result: IDataObject = {};
	for (const [index, row] of rows.entries()) {
		const name = String((row as IDataObject)?.name ?? '').trim();
		const value = (row as IDataObject)?.value;
		if (!URL_PARAMETER_NAME.test(name)) {
			throw new NodeOperationError(context.getNode(), `${label}: invalid name`, {
				message: `${label} row ${index + 1} has the name ${describeValue(name)}`,
				description:
					'A parameter name starts with a letter and has up to 64 letters, digits or underscores, as in ?source=newsletter.',
			});
		}
		if (typeof value !== 'string' && typeof value !== 'number') {
			throw new NodeOperationError(context.getNode(), `${label}: invalid value`, {
				message: `${label} row ${index + 1} (${name}) has no value`,
			});
		}
		if (name in result) {
			throw new NodeOperationError(context.getNode(), `${label}: repeated name`, {
				message: `${label} names "${name}" twice. Keep one row per parameter.`,
			});
		}
		result[name] = String(value);
	}
	return result;
}

/**
 * Read the selection from a collection of `responseFilterOptions` into the
 * contract's names. Only fields the author added are read, and "Any" sends
 * nothing.
 */
export function readResponseFilters(
	context: IExecuteSingleFunctions,
	collectionPath: string,
): IDataObject {
	const collected = (context.getNodeParameter(collectionPath, {}) ?? {}) as IDataObject;
	const filters: IDataObject = { ...readSessions(context, collected.sessionIds) };

	for (const [field, key, label] of [
		['scoreMin', 'score_min', 'Minimum Score'],
		['scoreMax', 'score_max', 'Maximum Score'],
	] as const) {
		const value = collected[field];
		if (value === undefined || value === '') continue;
		const number = typeof value === 'string' ? Number(value) : value;
		if (typeof number !== 'number' || !Number.isFinite(number) || number < 0) {
			throw new NodeOperationError(context.getNode(), `${label} is not a score`, {
				message: `"${label}" has to be a number of points from 0, not ${describeValue(value)}`,
			});
		}
		filters[key] = number;
	}
	if (
		typeof filters.score_min === 'number' &&
		typeof filters.score_max === 'number' &&
		filters.score_min > filters.score_max
	) {
		throw new NodeOperationError(context.getNode(), 'Score range is empty', {
			message: '"Minimum Score" is above "Maximum Score", so no response could match',
		});
	}

	const passed = collected.passed;
	if (passed !== undefined && passed !== 'any') {
		if (passed !== 'yes' && passed !== 'no') {
			throw new NodeOperationError(context.getNode(), 'Unknown quiz result', {
				message: `"Passed the Quiz" has to be "Any", "Passed" or "Not Passed", not ${describeValue(passed)}`,
			});
		}
		filters.passed = passed === 'yes';
	}

	const urlParams = readUrlParameterRows(context, collected.urlParams, 'URL Parameters');
	if (urlParams !== undefined) filters.url_params = urlParams;
	const abAssignment = readAbGroupRows(context, collected.abAssignment);
	if (abAssignment !== undefined) filters.ab_assignment = abAssignment;
	const abSeen = readAbSeen(context, collected.abSeen);
	if (abSeen !== undefined) filters.ab_seen = abSeen;

	return filters;
}

/**
 * Encode the filters for a GET query string. Lists and objects travel as one
 * JSON value, which is how the API reads structured filters on a GET, and a
 * `null` session as the text `null`, which the API turns back into `null`.
 */
function toQuery(filters: IDataObject): IDataObject {
	const qs: IDataObject = {};
	for (const [key, value] of Object.entries(filters)) {
		if (key === 'session_id') qs[key] = value === null ? 'null' : value;
		else if (key === 'session_ids' || key === 'url_params' || key === 'ab_assignment' || key === 'ab_seen') qs[key] = JSON.stringify(value);
		else qs[key] = value;
	}
	return qs;
}

/** The Response Filters collection, for one set of operations. */
export function responseFiltersField(
	displayOptions: IDisplayOptions,
	target: 'query' | 'body',
): INodeProperties {
	return {
		displayName: 'Response Filters',
		name: 'responseFilters',
		type: 'collection',
		placeholder: 'Add filter',
		default: {},
		displayOptions,
		description:
			'Only responses from particular live sessions, with a particular quiz result, from links with particular URL parameters, or in particular A/B test groups. Filters combine.',
		routing: {
			send: {
				preSend: [target === 'query' ? setResponseFiltersIntoQuery : setResponseFiltersIntoBody],
			},
		},
		options: responseFilterOptions,
	};
}

export const setResponseFiltersIntoQuery: PreSendAction = async function (
	this: IExecuteSingleFunctions,
	requestOptions: IHttpRequestOptions,
): Promise<IHttpRequestOptions> {
	const filters = readResponseFilters(this, 'responseFilters');
	if (Object.keys(filters).length === 0) return requestOptions;
	requestOptions.qs = { ...(requestOptions.qs ?? {}), ...toQuery(filters) };
	return requestOptions;
};

export const setResponseFiltersIntoBody: PreSendAction = async function (
	this: IExecuteSingleFunctions,
	requestOptions: IHttpRequestOptions,
): Promise<IHttpRequestOptions> {
	const filters = readResponseFilters(this, 'responseFilters');
	if (Object.keys(filters).length === 0) return requestOptions;
	requestOptions.body = { ...((requestOptions.body as IDataObject) ?? {}), ...filters };
	return requestOptions;
};
