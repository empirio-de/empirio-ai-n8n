import {
	NodeHelpers,
	type IDataObject,
	type IHttpRequestOptions,
	type INodeProperties,
	type PreSendAction,
} from 'n8n-workflow';
import { describe, expect, it } from 'vitest';

import { EmpirioAi } from '../nodes/EmpirioAi/EmpirioAi.node';
import { setGrouping } from '../nodes/EmpirioAi/AnalyticsFilters';
import {
	setAnswerFiltersIntoBody,
	setAnswerFiltersIntoQuery,
	setResponseFiltersIntoBody,
	setResponseFiltersIntoQuery,
} from '../nodes/EmpirioAi/GenericFunctions';
import { getLiveSessionFilters } from '../nodes/EmpirioAi/ModeOptions';
import { createMockContext, visibleFields } from './helpers';

const SURVEY_ID = '3f8d4b21-7a95-4c6e-89b1-2d5e7f1c9a34';
const SESSION_A = '6a1f2c84-9b3d-4e57-8c21-7f0a5d3b9e64';
const SESSION_B = '7b2a3d95-0c4e-4f68-9d32-8a1b6e4c0f75';

const { properties } = new EmpirioAi().description;

async function run(
	action: PreSendAction,
	parameters: Record<string, unknown>,
	respond?: () => unknown,
) {
	const { context, requests } = createMockContext({
		parameters: { surveyId: SURVEY_ID, ...parameters },
		respond,
	});
	const result = await action.call(context, { url: '' } as IHttpRequestOptions);
	return {
		qs: result.qs as IDataObject | undefined,
		body: result.body as IDataObject | undefined,
		requests,
	};
}

describe('Response Filters', () => {
	it('is offered with readable fields on every response read, both exports and Get Stats', () => {
		for (const [resource, operation] of [
			['response', 'getAll'],
			['response', 'getAggregates'],
			['response', 'getCrosstab'],
			['response', 'exportResponses'],
			['response', 'exportCharts'],
			['survey', 'getStats'],
		]) {
			const field = visibleFields(properties, { resource, operation }).find(
				(candidate) => candidate.name === 'responseFilters',
			);
			expect(field?.type, `${resource}:${operation}`).toBe('collection');
			// The results tab's filter card order.
			expect((field?.options as INodeProperties[]).map((option) => option.displayName)).toEqual([
				'Live Session Names or IDs',
				'Minimum Score',
				'Maximum Score',
				'Passed the Quiz',
				'URL Parameters',
				'A/B Test Groups',
				'A/B Test Differences Seen',
			]);
		}
	});

	it('sends one session as session_id, "Outside Any Live Session" as null', async () => {
		expect(
			(await run(setResponseFiltersIntoQuery, { responseFilters: { sessionIds: [SESSION_A] } }))
				.qs,
		).toEqual({
			session_id: SESSION_A,
		});
		expect(
			(await run(setResponseFiltersIntoQuery, { responseFilters: { sessionIds: ['null'] } })).qs,
		).toEqual({
			session_id: 'null',
		});
		expect(
			(await run(setResponseFiltersIntoBody, { responseFilters: { sessionIds: ['null'] } })).body,
		).toEqual({
			session_id: null,
		});
	});

	it('sends several sessions as session_ids, a JSON array on GET so null survives', async () => {
		const sessionIds = [SESSION_A, 'null', SESSION_B];
		expect(
			(await run(setResponseFiltersIntoQuery, { responseFilters: { sessionIds } })).qs,
		).toEqual({
			session_ids: JSON.stringify([SESSION_A, null, SESSION_B]),
		});
		expect(
			(await run(setResponseFiltersIntoBody, { responseFilters: { sessionIds } })).body,
		).toEqual({
			session_ids: [SESSION_A, null, SESSION_B],
		});
	});

	it('sends URL parameter rows as one object, and the quiz filters with zero and false kept', async () => {
		const responseFilters = {
			urlParams: {
				parameter: [
					{ name: 'source', value: 'newsletter' },
					{ name: 'utm_medium', value: 'mail' },
				],
			},
			scoreMin: 0,
			scoreMax: 10,
			passed: 'no',
		};
		expect((await run(setResponseFiltersIntoQuery, { responseFilters })).qs).toEqual({
			url_params: JSON.stringify({ source: 'newsletter', utm_medium: 'mail' }),
			score_min: 0,
			score_max: 10,
			passed: false,
		});
		expect((await run(setResponseFiltersIntoBody, { responseFilters })).body).toEqual({
			url_params: { source: 'newsletter', utm_medium: 'mail' },
			score_min: 0,
			score_max: 10,
			passed: false,
		});
	});

	it('sends nothing for "Any" and for an empty collection', async () => {
		expect(
			(await run(setResponseFiltersIntoQuery, { responseFilters: { passed: 'any' } })).qs,
		).toBeUndefined();
		expect((await run(setResponseFiltersIntoBody, { responseFilters: {} })).body).toBeUndefined();
	});

	it.each([
		[{ sessionIds: ['not-a-session'] }, /not a live session ID/],
		[{ urlParams: { parameter: [{ name: '2fa', value: 'x' }] } }, /has the name "2fa"/],
		[
			{
				urlParams: {
					parameter: [
						{ name: 'a', value: '1' },
						{ name: 'a', value: '2' },
					],
				},
			},
			/names "a" twice/,
		],
		[{ scoreMin: 5, scoreMax: 1 }, /above "Maximum Score"/],
		[{ passed: true }, /"Passed the Quiz"/],
	])('refuses %j before the request', async (responseFilters, message) => {
		await expect(run(setResponseFiltersIntoQuery, { responseFilters })).rejects.toThrow(message);
	});

	it('loads the sessions from the survey read with "Outside Any Live Session" first', async () => {
		const { context, requests } = createMockContext({
			parameters: {},
			respond: () => ({
				ok: true,
				data: {
					live_sessions: { total_count: 2, sessions: [
						{
							id: SESSION_A,
							name: 'Monday',
							status: 'active',
							started_at: '2026-10-12T09:00:00Z',
						},
						{
							id: SESSION_B,
							name: null,
							status: 'ended',
							started_at: '2026-10-05T09:00:00Z',
						},
					] },
				},
			}),
		});
		context.getCurrentNodeParameter = (name: string) =>
			name === 'surveyId' ? SURVEY_ID : undefined;
		const options = await getLiveSessionFilters.call(context);
		expect(requests.map((request) => [request.options.method, request.options.url])).toEqual([
			['GET', expect.stringMatching(new RegExp(`/surveys/${SURVEY_ID}$`))],
		]);
		expect(options.map((option) => [option.name, option.value])).toEqual([
			['Outside Any Live Session', 'null'],
			['Monday (active)', SESSION_A],
			[expect.stringContaining('(ended)'), SESSION_B],
		]);
	});
});

describe('Answer Filters: one builder with Match', () => {
	const respond = () => ({
		ok: true,
		data: {
			published: {
				questions: [
					{ question_id: 'q_rate', type: 'rating' },
					{ question_id: 'q_mail', type: 'email' },
				],
			},
		},
	});

	it('offers Match in every row, defaulting to Has This Answer', () => {
		const field = visibleFields(properties, {
			resource: 'response',
			operation: 'exportResponses',
		}).find((candidate) => candidate.name === 'answerFilters');
		const row = (field?.options as Array<{ values: INodeProperties[] }>)[0].values;
		expect(row.map((value) => value.name)).toEqual(['questionId', 'match', 'answer']);
		expect(row[1].default).toBe('answer');
		expect(row[2].displayOptions).toEqual({ show: { match: ['answer'] } });
	});

	it('keeps the answer of a row stored without Match, through n8n parameter resolution', () => {
		const description = new EmpirioAi().description;
		const resolved = NodeHelpers.getNodeParameters(
			description.properties,
			{
				resource: 'response',
				operation: 'exportResponses',
				surveyId: { mode: 'id', value: SURVEY_ID },
				answerFilters: { filter: [{ questionId: 'q_rate', answer: '4' }] },
			},
			false,
			false,
			{ typeVersion: 1 },
			description,
		) as IDataObject;
		expect((resolved.answerFilters as IDataObject).filter).toEqual([
			{ questionId: 'q_rate', answer: '4' },
		]);
	});

	it('is offered on Get Aggregates and Get Stats too, sent on the query string', () => {
		for (const [resource, operation] of [
			['response', 'getAggregates'],
			['survey', 'getStats'],
		]) {
			const field = visibleFields(properties, { resource, operation }).find(
				(candidate) => candidate.name === 'answerFilters',
			);
			expect(field?.routing?.send?.preSend, `${resource}:${operation}`).toEqual([
				setAnswerFiltersIntoQuery,
			]);
		}
	});

	it('turns Is Answered and Is Unanswered into presence rows without reading the survey', async () => {
		const { body, requests } = await run(
			setAnswerFiltersIntoBody,
			{
				answerFilters: {
					filter: [
						{ questionId: 'q_mail', match: 'answered' },
						{ questionId: 'q_rate', match: 'unanswered', answer: 'left behind' },
					],
				},
			},
			respond,
		);
		expect(body).toEqual({
			answer_filters: [
				{ question_id: 'q_mail', presence: 'answered' },
				{ question_id: 'q_rate', presence: 'unanswered' },
			],
		});
		expect(requests).toHaveLength(0);
	});

	it('reads a row without Match as Has This Answer, the default n8n leaves unstored', async () => {
		const { body } = await run(
			setAnswerFiltersIntoBody,
			{ answerFilters: { filter: [{ questionId: 'q_rate', answer: '4' }] } },
			respond,
		);
		expect(body).toEqual({ answer_filters: [{ question_id: 'q_rate', answer: 4 }] });
	});

	it('sends the rows of a GET as one JSON array, keeping false and zero', async () => {
		const { qs } = await run(
			setAnswerFiltersIntoQuery,
			{
				answerFilters: {
					filter: [
						{ questionId: 'q_rate', match: 'answer', answer: 0 },
						{ questionId: 'q_mail', match: 'unanswered' },
					],
				},
			},
			respond,
		);
		expect(qs).toEqual({
			answer_filters: JSON.stringify([
				{ question_id: 'q_rate', answer: 0 },
				{ question_id: 'q_mail', presence: 'unanswered' },
			]),
		});
	});

	it('takes up to 200 rows on GET and body requests and refuses an unknown Match', async () => {
		const rows = Array.from({ length: 150 }, () => ({ questionId: 'q_mail', match: 'answered' }));
		await expect(
			run(setAnswerFiltersIntoQuery, { answerFilters: { filter: rows } }),
		).resolves.toBeDefined();
		await expect(
			run(setAnswerFiltersIntoBody, {
				answerFilters: { filter: Array.from({ length: 200 }, () => rows[0]) },
			}),
		).resolves.toBeDefined();
		await expect(
			run(setAnswerFiltersIntoBody, {
				answerFilters: { filter: Array.from({ length: 201 }, () => rows[0]) },
			}),
		).rejects.toThrow(/at most 200/);
		await expect(
			run(setAnswerFiltersIntoBody, {
				answerFilters: { filter: [{ questionId: 'q_mail', match: 'maybe' }] },
			}),
		).rejects.toThrow(/"Match"/);
	});
});

describe('Get Aggregates and Get Stats options', () => {
	const options = (resource: string, operation: string) =>
		(
			visibleFields(properties, { resource, operation }).find((field) => field.name === 'options')
				?.options as INodeProperties[]
		).map((field) => [field.name, field.routing?.send?.property]);

	it('map onto the documented query parameters', () => {
		expect(options('response', 'getAggregates')).toEqual([
			['dateFrom', 'date_from'],
			['dateTo', 'date_to'],
			['includeIncompleteParticipations', 'include_incomplete_participations'],
			['groupBy', undefined],
			['abTestId', undefined],
			['includeQuizMetrics', 'include_quiz_metrics'],
			['questionIds', 'question_ids'],
		]);
		expect(options('survey', 'getStats')).toEqual([
			['dateFrom', 'date_from'],
			['dateTo', 'date_to'],
			['includeIncompleteParticipations', 'include_incomplete_participations'],
		]);
	});

	it('send Group By as group_by, and the A/B test it names as ab_test_id', async () => {
		expect((await run(setGrouping, { options: { groupBy: 'session' } })).qs).toEqual({
			group_by: 'session',
		});
		expect(
			(await run(setGrouping, { options: { groupBy: 'ab_group', abTestId: ' abt_intro ' } })).qs,
		).toEqual({ group_by: 'ab_group', ab_test_id: 'abt_intro' });
		// A test ID left behind by a switch back to Live Session is not sent.
		expect(
			(await run(setGrouping, { options: { groupBy: 'session', abTestId: 'abt_intro' } })).qs,
		).toEqual({ group_by: 'session' });
		expect((await run(setGrouping, { options: {} })).qs).toBeUndefined();
	});

	it.each([
		[{ groupBy: 'ab_group' }, /add "A\/B Test ID"/],
		[{ groupBy: 'ab_group', abTestId: 'not an id' }, /not "not an id"/],
		[{ groupBy: 'question' }, /"Group By" has to be/],
	])('refuses the grouping %j before the request', async (options, message) => {
		await expect(run(setGrouping, { options })).rejects.toThrow(message);
	});

	it('show the A/B test ID only for Group By A/B Test', () => {
		const field = (
			visibleFields(properties, { resource: 'response', operation: 'getAggregates' }).find(
				(candidate) => candidate.name === 'options',
			)?.options as INodeProperties[]
		).find((candidate) => candidate.name === 'abTestId');
		expect(field?.displayOptions).toEqual({ show: { groupBy: ['ab_group'] } });
	});
});
