import { describe, expect, it } from 'vitest';
import type { IDataObject, IHttpRequestOptions, INodeProperties } from 'n8n-workflow';

import { EmpirioAi } from '../nodes/EmpirioAi/EmpirioAi.node';
import { setAnswerFiltersIntoBody } from '../nodes/EmpirioAi/GenericFunctions';
import { createMockContext, visibleFields } from './helpers';

const SURVEY_ID = '3f8d4b21-7a95-4c6e-89b1-2d5e7f1c9a34';
const { properties } = new EmpirioAi().description;

const PUBLISHED = [
	{ question_id: 'q_choice', question: 'Colour?', type: 'single-choice' },
	{ question_id: 'q_multi', question: 'Colours?', type: 'multiple-choice' },
	{ question_id: 'q_text', question: 'Comment?', type: 'text' },
	{ question_id: 'q_rating', question: 'Rate us', type: 'rating' },
	{ question_id: 'q_yesno', question: 'Again?', type: 'yes-no' },
	{ question_id: 'q_matrix', question: 'Grid', type: 'matrix' },
];

/**
 * Run the filter builder over a set of rows.
 *
 * `requests` is returned alongside the body so a test can assert that the
 * published definition was read — or that it was not.
 */
async function build(
	rows: Array<{ questionId?: unknown; answer?: unknown }>,
	published: unknown[] = PUBLISHED,
): Promise<{ body: IDataObject; reads: number }> {
	const { context, requests } = createMockContext({
		parameters: { surveyId: SURVEY_ID, answerFilters: { filter: rows } },
		respond: () => ({ ok: true, data: { published: { questions: published } } }),
	});

	const result = (await setAnswerFiltersIntoBody.call(context, {
		url: '',
	} as IHttpRequestOptions)) as IHttpRequestOptions;

	return { body: (result.body ?? {}) as IDataObject, reads: requests.length };
}

describe('Answer Filters as a repeatable field', () => {
	it('offers a question dropdown rather than a field to paste IDs into', () => {
		const field = visibleFields(properties, {
			resource: 'response',
			operation: 'exportResponses',
		}).find((candidate) => candidate.name === 'answerFilters');

		expect(field?.type).toBe('fixedCollection');
		const row = (field?.options as Array<{ values: INodeProperties[] }>)[0].values;
		const question = row.find((value) => value.name === 'questionId');

		expect(question?.type).toBe('options');
		expect(question?.typeOptions?.loadOptionsMethod).toBe('getQuestions');
		expect(question?.typeOptions?.loadOptionsDependsOn).toEqual(['surveyId.value']);
	});

	it('is offered on both exports and nowhere else', () => {
		const shows = (operation: string) =>
			visibleFields(properties, { resource: 'response', operation }).some(
				(field) => field.name === 'answerFilters',
			);

		expect(shows('exportResponses')).toBe(true);
		expect(shows('exportCharts')).toBe(true);
		expect(shows('getAll')).toBe(false);
		expect(shows('delete')).toBe(false);
	});
});

describe('Answer Filters reach the API as the contract writes them', () => {
	it('gives each answer the shape its question needs', async () => {
		const { body } = await build([
			{ questionId: 'q_choice', answer: 'opt_2b7e14a9' },
			{ questionId: 'q_rating', answer: '4' },
			{ questionId: 'q_yesno', answer: 'true' },
			{ questionId: 'q_matrix', answer: '{"row_a":"col_b"}' },
			{ questionId: 'q_multi', answer: '["opt_a","opt_b"]' },
		]);

		expect(body.answer_filters).toEqual([
			{ question_id: 'q_choice', answer: 'opt_2b7e14a9' },
			{ question_id: 'q_rating', answer: 4 },
			{ question_id: 'q_yesno', answer: true },
			{ question_id: 'q_matrix', answer: { row_a: 'col_b' } },
			{ question_id: 'q_multi', answer: ['opt_a', 'opt_b'] },
		]);
	});

	it('reads the published definition once for string and typed answers', async () => {
		const both = await build([
			{ questionId: 'q_rating', answer: '4' },
			{ questionId: 'q_choice', answer: 'opt_a' },
		]);
		expect(both.reads).toBe(1);

		// Typed expressions must be checked against the same published question type.
		const typed = await build([{ questionId: 'q_rating', answer: 4 }]);
		expect(typed.reads).toBe(1);
		expect(typed.body.answer_filters).toEqual([{ question_id: 'q_rating', answer: 4 }]);
	});

	it.each([false, true])(
		'rejects a blank configured row with other filters: %s',
		async (withOther) => {
			const rows = [
				...(withOther ? [{ questionId: 'q_choice', answer: 'opt_a' }] : []),
				{ questionId: '', answer: '' },
			];
			await expect(build(rows)).rejects.toThrow(/names no question/);
		},
	);

	it('leaves a question the published survey does not have alone', async () => {
		// The type is unknown, so nothing is converted and the API reports the
		// unresolved filter itself.
		const { body } = await build([{ questionId: 'q_gone', answer: 'whatever' }]);

		expect(body.answer_filters).toEqual([{ question_id: 'q_gone', answer: 'whatever' }]);
	});
});

describe('Answer Filters refuse a shape that would export against nothing', () => {
	it.each([
		['a number question given words', 'q_rating', 'very good', /is a number/],
		['a yes/no question given a word', 'q_yesno', 'maybe', /true or false/],
		['a matrix question given a plain value', 'q_matrix', 'col_b', /row_id/],
	])('refuses %s', async (_label, questionId, answer, message) => {
		await expect(build([{ questionId, answer }])).rejects.toThrow(message);
	});

	it('refuses an answer that starts like JSON and does not parse', async () => {
		await expect(build([{ questionId: 'q_multi', answer: '["opt_a",]' }])).rejects.toThrow(
			/does not parse/,
		);
	});

	it('refuses a row with an answer but no question', async () => {
		await expect(build([{ questionId: '', answer: 'opt_a' }])).rejects.toThrow(/names no question/);
	});

	it('refuses more rows than one export takes', async () => {
		const rows = Array.from({ length: 201 }, () => ({
			questionId: 'q_choice',
			answer: 'opt_a',
		}));

		await expect(build(rows)).rejects.toThrow(/at most 200/);
	});
});

describe('Answer Filters preserve literal values and validate parsed shapes', () => {
	it.each(['[Other]', '{}', '{unfinished', '["A","B"]', '"quoted"'])(
		'preserves scalar text and single-choice value %s',
		async (answer) => {
			const { body } = await build([
				{ questionId: 'q_text', answer },
				{ questionId: 'q_choice', answer },
			]);
			expect(body.answer_filters).toEqual([
				{ question_id: 'q_text', answer },
				{ question_id: 'q_choice', answer },
			]);
		},
	);

	it('supports literal JSON-looking labels on array-answer questions', async () => {
		const { body } = await build([
			{ questionId: 'q_multi', answer: '"[Other]"' },
			{ questionId: 'q_multi', answer: '{}' },
		]);
		expect(body.answer_filters).toEqual([
			{ question_id: 'q_multi', answer: '[Other]' },
			{ question_id: 'q_multi', answer: '{}' },
		]);
	});

	it.each([
		['q_rating', '{}'],
		['q_rating', '[]'],
		['q_rating', 'Infinity'],
		['q_rating', '1e999'],
		['q_rating', [4]],
		['q_rating', true],
		['q_yesno', '[]'],
		['q_yesno', '{}'],
		['q_yesno', 1],
		['q_matrix', '[]'],
		['q_matrix', '{}'],
		['q_matrix', '{"row":""}'],
		['q_matrix', '{"":"col"}'],
		['q_matrix', '{"row":["col"]}'],
		['q_matrix', []],
		['q_choice', ['A']],
		['q_multi', '[]'],
		['q_multi', '[1]'],
		['q_multi', '[""]'],
		['q_multi', [false]],
	])('rejects invalid %s answer %j even with typed expressions', async (questionId, answer) => {
		await expect(build([{ questionId: questionId as string, answer }])).rejects.toThrow();
	});

	it.each([Infinity, NaN, [], {}, [1], { row: [] }])(
		'rejects malformed fully typed answer %j',
		async (answer) => {
			await expect(build([{ questionId: 'q_gone', answer }])).rejects.toThrow();
		},
	);
});

describe('Answer Filters never silently discard malformed input', () => {
	async function run(answerFilters: unknown) {
		const { context } = createMockContext({ parameters: { surveyId: SURVEY_ID, answerFilters } });
		return setAnswerFiltersIntoBody.call(context, { url: '' } as IHttpRequestOptions);
	}
	it('allows omitted filters, the empty collection and an empty row list', async () => {
		const { context } = createMockContext({ parameters: { surveyId: SURVEY_ID } });
		await expect(
			setAnswerFiltersIntoBody.call(context, { url: '' } as IHttpRequestOptions),
		).resolves.toEqual({ url: '' });
		await expect(run({})).resolves.toEqual({ url: '' });
		await expect(run({ filter: [] })).resolves.toEqual({ url: '' });
	});
	it.each([
		null,
		[],
		'[]',
		false,
		{ filters: [] },
		{ filter: undefined },
		{ filter: null },
		{ filter: {} },
		{ filter: [], ignored: true },
		{ filter: [null] },
		{ filter: [false] },
		{ filter: [[]] },
		{ filter: [{}] },
		{ filter: [{ questionId: 'q_choice' }] },
		{ filter: [{ questionId: 'q_choice', answer: null }] },
		{ filter: [{ questionId: '', answer: '', ignored: true }] },
		{ filter: [{ questionId: 'q_choice', answer: 'A', typo: true }] },
	])('rejects malformed collection %j', async (answerFilters) => {
		await expect(run(answerFilters)).rejects.toThrow();
	});
});
