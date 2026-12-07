import type {
	IDataObject,
	IExecuteSingleFunctions,
	IHttpRequestOptions,
	INodeProperties,
	PreSendAction,
} from 'n8n-workflow';
import { NodeOperationError } from 'n8n-workflow';

import { describeValue, instantRouting } from '../shared/parameters';

const AB_ID = /^[A-Za-z0-9_-]{1,64}$/;
const GROUPINGS = ['session', 'ab_group'];

/** Group By: `group_by`, and for an A/B test the `ab_test_id` it names. */
export const setGrouping: PreSendAction = async function (
	this: IExecuteSingleFunctions,
	requestOptions: IHttpRequestOptions,
): Promise<IHttpRequestOptions> {
	const groupBy = this.getNodeParameter('options.groupBy', '') as unknown;
	if (groupBy === '' || groupBy === undefined || groupBy === null) return requestOptions;
	if (typeof groupBy !== 'string' || !GROUPINGS.includes(groupBy)) {
		throw new NodeOperationError(this.getNode(), 'Unknown grouping', {
			message: `"Group By" has to be "Live Session" or "A/B Test", not ${describeValue(groupBy)}`,
		});
	}
	const qs: IDataObject = { ...(requestOptions.qs ?? {}), group_by: groupBy };
	if (groupBy === 'ab_group') {
		const raw = this.getNodeParameter('options.abTestId', '') as unknown;
		const testId = typeof raw === 'string' ? raw.trim() : '';
		if (!AB_ID.test(testId)) {
			throw new NodeOperationError(this.getNode(), 'Not an A/B test ID', {
				message: testId
					? `"A/B Test ID" has to be an A/B test ID as Survey → Get reports it, not "${testId}"`
					: '"Group By" is "A/B Test", so add "A/B Test ID"',
			});
		}
		qs.ab_test_id = testId;
	}
	requestOptions.qs = qs;
	return requestOptions;
};

/**
 * The options Get Aggregates and Get Stats share: the date window and whether
 * started but unfinished participations count. Get Aggregates adds the
 * grouping (`group_by`, with `ab_test_id` for an A/B test) and the quiz
 * metrics, which only it reports.
 *
 * Options in the operation's Options collection, the same names and the same
 * place Get Many and the two exports keep their date filters.
 */
export function analyticsOptions(operation: 'getAggregates' | 'getStats'): INodeProperties[] {
	const shared: INodeProperties[] = [
		{
			displayName: 'Date From',
			name: 'dateFrom',
			type: 'dateTime',
			default: '',
			routing: instantRouting('options.dateFrom', 'query', 'date_from', 'Date From'),
			description: 'Only count responses submitted at or after this moment',
		},
		{
			displayName: 'Date To',
			name: 'dateTo',
			type: 'dateTime',
			default: '',
			routing: instantRouting('options.dateTo', 'query', 'date_to', 'Date To'),
			description: 'Only count responses submitted at or before this moment',
		},
		{
			displayName: 'Include Incomplete Participations',
			name: 'includeIncompleteParticipations',
			type: 'boolean',
			default: false,
			routing: { send: { type: 'query', property: 'include_incomplete_participations' } },
			description:
				'Whether participations that were started but never submitted count toward the answers. Quiz figures always use submitted responses only.',
		},
	];
	if (operation === 'getStats') return shared;

	return [
		...shared,
		{
			displayName: 'Group By',
			name: 'groupBy',
			type: 'options',
			default: 'session',
			options: [
				{
					name: 'Live Session',
					value: 'session',
					description: 'One block per live session, plus one for responses outside any session',
				},
				{ name: 'A/B Test', value: 'ab_group', description: 'One block per group of the A/B test below' },
			],
			routing: { send: { preSend: [setGrouping] } },
			description:
				'Whether to add one result block per live session or per A/B test group under groups. Grouping by live session needs the session comparison feature of your plan.',
		},
		{
			displayName: 'A/B Test ID',
			name: 'abTestId',
			type: 'string',
			default: '',
			placeholder: 'e.g. abt_intro',
			displayOptions: { show: { groupBy: ['ab_group'] } },
			description: 'The ID of the A/B test whose groups to compare, as Survey → Get reports it',
		},
		{
			displayName: 'Include Quiz Metrics',
			name: 'includeQuizMetrics',
			type: 'boolean',
			default: true,
			routing: {
				send: {
					type: 'query',
					property: 'include_quiz_metrics',
					value: '={{ $value ? undefined : false }}',
				},
			},
			description:
				'Whether to report for every scored question how many responses got it right. They are included unless this is turned off.',
		},
	];
}
