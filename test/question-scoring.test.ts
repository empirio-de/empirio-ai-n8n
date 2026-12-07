import type { IDataObject, IHttpRequestOptions, INodeProperties } from 'n8n-workflow';
import { describe, expect, it } from 'vitest';

import { EmpirioAi } from '../nodes/EmpirioAi/EmpirioAi.node';
import { buildUpdateIntoBody } from '../nodes/EmpirioAi/UpdateBuilder';
import { questionEntryFields } from '../nodes/EmpirioAi/QuestionBuilder';
import { questionFields } from '../nodes/EmpirioAi/QuestionDescription';
import { CHART_TYPES, SCORING_TYPES, TEXT_DISPLAY_TYPES } from '../nodes/EmpirioAi/QuestionScoring';
import { buildQuestionsIntoBody } from '../nodes/EmpirioAi/QuestionTransformer';
import {
	buildQuestionAddIntoBody,
	buildQuestionUpdateIntoBody,
} from '../nodes/EmpirioAi/SurveyEdits';

const { properties } = new EmpirioAi().description;

function context(parameters: IDataObject) {
	return {
		getNode: () => ({ name: 'empirio.ai' }),
		getNodeParameter: (name: string, fallback?: unknown) => parameters[name] ?? fallback,
	};
}

const options = (...entries: Array<string | [string, boolean]>) => ({
	entry: entries.map((entry) =>
		Array.isArray(entry) ? { label: entry[0], correct: entry[1] } : { label: entry },
	),
});

/** One question through Survey → Create's builder, in a quiz unless another mode is given. */
async function create(entry: IDataObject, surveyMode = 'quiz'): Promise<IDataObject> {
	const result = await buildQuestionsIntoBody.call(
		context({
			'additionalFields.settings.mode.surveyMode': surveyMode,
			questionInput: 'builder',
			questionsBuilder: { question: [entry] },
		}) as never,
		{ url: '' } as IHttpRequestOptions,
	);
	return ((result.body as IDataObject).questions as IDataObject[])[0];
}

describe('Create: scoring from the question form', () => {
	it('creates a default scored ranking with an independent ordered solution', async () => {
		const question = await create({ type: 'ranking', question: 'Order', options: options('A', 'B', 'C'),
			correctOrder: { entry: [{ optionId: 'C' }, { optionId: 'option-1' }, { optionId: 'B' }] } });
		expect(question.scoring).toEqual({ enabled: true, points: 1, correct_order: ['option-3', 'option-1', 'option-2'] });
		expect((question.options as IDataObject[]).map(option => option.label)).toEqual(['A', 'B', 'C']);
		expect((await create({ type: 'ranking', question: 'Order', options: options('A', 'B') })).scoring).toEqual({ enabled: true, points: 1 });
	});

	it.each([['A', 'A', 'C'], ['A', 'B'], ['a', 'B', 'C'], ['A', 'option-1', 'C']])('rejects invalid ranking solution %j', async (...order) => {
		await expect(create({ type: 'ranking', question: 'Order', options: options('A', 'B', 'C'),
			correctOrder: { entry: order.map(optionId => ({ optionId })) } })).rejects.toThrow(/Correct Order/);
	});

	it('exposes an ordered native list for creation and update, under scoring conditions where available', () => {
		const create = questionEntryFields.find(field => field.name === 'correctOrder')!;
		expect(create.type).toBe('fixedCollection');
		expect(create.typeOptions).toMatchObject({ sortable: true, multipleValues: true });
		expect(create.displayOptions?.show).toEqual({ type: ['ranking'], scoreQuestion: [true] });
		const update = questionFields.find(field => field.name === 'correctOrder')!;
		expect(update.typeOptions).toMatchObject({ sortable: true, multipleValues: true });
		expect(update.description).toMatch(/Quizzes only, scored Ranking/);
	});

	it('sends ordered option IDs from the Update Survey native builder', async () => {
		const result = await buildUpdateIntoBody.call(context({
			mode: 'manual', editInput: 'builder',
			questionOperations: { change: [{ op: 'update', questionId: 'q_rank', correctOrder: { entry: [{ optionId: 'c' }, { optionId: 'a' }, { optionId: 'b' }] } }] },
		}) as never, { url: '' } as IHttpRequestOptions);
		expect((result.body as IDataObject).question_operations).toEqual([{ op: 'update', question_id: 'q_rank', changes: { scoring: { correct_order: ['c', 'a', 'b'] } } }]);
	});
	it('names the correct options with refs and lists them in correct_option_ids', async () => {
		expect(
			await create({
				type: 'single-choice',
				question: 'Capital of France?',
				options: options('Berlin', ['Paris', true], 'Rome'),
				scoreQuestion: true,
				points: 2,
				explanation: ' Paris is the capital. ',
			}),
		).toEqual({
			type: 'single-choice',
			question: 'Capital of France?',
			options: ['Berlin', { label: 'Paris', ref: 'option-2' }, 'Rome'],
			scoring: {
				enabled: true,
				points: 2,
				explanation: 'Paris is the capital.',
				correct_option_ids: ['option-2'],
			},
		});
	});

	it('takes several correct options on Multiple Choice, keeping option images', async () => {
		const question = await create({
			type: 'image-multiple-choice',
			question: 'Which are birds?',
			options: {
				entry: [
					{ label: 'Owl', imageUrl: 'https://cdn.example.com/owl.png', correct: true },
					{ label: 'Cat', imageUrl: 'https://cdn.example.com/cat.png', correct: false },
					{ label: 'Hen', imageUrl: 'https://cdn.example.com/hen.png', correct: true },
				],
			},
			scoreQuestion: true,
		});
		expect(question.options).toEqual([
			{ label: 'Owl', image_url: 'https://cdn.example.com/owl.png', ref: 'option-1' },
			{ label: 'Cat', image_url: 'https://cdn.example.com/cat.png' },
			{ label: 'Hen', image_url: 'https://cdn.example.com/hen.png', ref: 'option-3' },
		]);
		expect(question.scoring).toEqual({
			enabled: true,
			points: 1,
			correct_option_ids: ['option-1', 'option-3'],
		});
	});

	it('scores yes/no with correct_boolean and a number with numeric_range', async () => {
		expect(
			(
				await create({
					type: 'yes-no',
					question: 'Earth round?',
					scoreQuestion: true,
					correctBoolean: 'yes',
				})
			).scoring,
		).toEqual({ enabled: true, points: 1, correct_boolean: true });
		expect(
			(
				await create({
					type: 'number',
					question: '7 × 6?',
					scoreQuestion: true,
					points: 3,
					correctMinimum: 42,
					correctMaximum: 42,
				})
			).scoring,
		).toEqual({ enabled: true, points: 3, numeric_range: { min: 42, max: 42 } });
	});

	it('preserves an explicit unscored choice in the creation request', async () => {
		expect(
			(
				await create(
					{
						type: 'single-choice',
						question: 'Pick',
						options: options('A', 'B'),
						scoreQuestion: false,
					},
					'quiz',
				)
			).scoring,
		).toEqual({ enabled: false });
	});

	it.each(['', 'survey', 'live'])(
		'does not disable future quiz scoring in the mode %p',
		async (surveyMode) => {
			const question = await create(
				{
					type: 'single-choice',
					question: 'Pick',
					options: options('A', 'B'),
					scoreQuestion: false,
				},
				surveyMode,
			);
			expect(question).not.toHaveProperty('scoring');
		},
	);

	it.each(['', 'survey', 'live'])(
		'sends no scoring and no Correct toggles in the mode %p, as the web UI shows scoring only for quizzes',
		async (surveyMode) => {
			expect(
				await create(
					{
						type: 'single-choice',
						question: 'Capital of France?',
						options: options('Berlin', ['Paris', true]),
						scoreQuestion: true,
						points: 2,
					},
					surveyMode,
				),
			).toEqual({ type: 'single-choice', question: 'Capital of France?', options: ['Berlin', 'Paris'] });
			expect(
				await create({ type: 'yes-no', question: 'Round?', scoreQuestion: true, correctBoolean: 'no' }, surveyMode),
			).not.toHaveProperty('scoring');
		},
	);

	it.each([
		{ correctMinimum: 2 },
		{ correctMaximum: 2 },
		{ correctMinimum: '', correctMaximum: 2 },
	])('rejects an incomplete numeric solution %p', async (range) => {
		await expect(
			create({ type: 'number', question: 'N', scoreQuestion: true, ...range }),
		).rejects.toThrow(/Correct (Minimum|Maximum)/);
	});

	it.each([
		[
			'a Correct toggle on a ranking',
			{ type: 'ranking', question: 'Order', options: options(['A', true], 'B') },
			/"A" is marked Correct, but this question type cannot be scored/,
		],
		[
			'a Correct toggle with scoring off',
			{ type: 'single-choice', question: 'Q', options: options(['A', true], 'B') },
			/marked Correct, but Score This Question is off/,
		],
		[
			'two correct options on single choice',
			{
				type: 'dropdown',
				question: 'Q',
				options: options(['A', true], ['B', true]),
				scoreQuestion: true,
			},
			/2 answer options are marked Correct, but this question takes exactly one/,
		],
		[
			'no correct option',
			{
				type: 'multiple-choice',
				question: 'Q',
				options: options('A', 'B'),
				scoreQuestion: true,
			},
			/no answer option is marked Correct/,
		],
		[
			'an empty number range',
			{ type: 'number', question: 'Q', scoreQuestion: true, correctMinimum: 5, correctMaximum: 1 },
			/"Correct Minimum" \(5\) is above "Correct Maximum" \(1\)/,
		],
		[
			'points that are not a whole number',
			{ type: 'yes-no', question: 'Q', scoreQuestion: true, points: 1.5 },
			/"Points" has to be a whole number/,
		],
		[
			'a Correct toggle that is neither on nor off',
			{
				type: 'single-choice',
				question: 'Q',
				options: { entry: [{ label: 'A', correct: 'yes' }, { label: 'B' }] },
			},
			/neither on nor off/,
		],
	])('refuses %s, naming the question', async (_label, entry, message) => {
		await expect(create(entry)).rejects.toThrow(/Question 1/);
		await expect(create(entry)).rejects.toThrow(message);
	});

	it.each([true, false])('preserves explicit text voting %s on create', async (votingEnabled) => {
		expect(
			(await create({ type: 'text', question: 'Ideas?', votingEnabled })).presentation,
		).toEqual({ voting_enabled: votingEnabled });
		expect(await create({ type: 'text', question: 'Ideas?' })).not.toHaveProperty('presentation');
		expect(await create({ type: 'email', question: 'Email?', votingEnabled })).not.toHaveProperty(
			'presentation',
		);
	});

	it('sends the result display for the types that have one', async () => {
		expect(
			(await create({ type: 'rating', question: 'Rate', max: 5, chartType: 'donut' })).presentation,
		).toEqual({ chart_type: 'donut' });
		expect(
			(await create({ type: 'text', question: 'Ideas?', textDisplay: 'cloud' })).presentation,
		).toEqual({ text_display: 'cloud' });
		expect(await create({ type: 'email', question: 'Mail?', chartType: 'pie' })).not.toHaveProperty(
			'presentation',
		);
	});
});

describe('the scoring and display fields of the question form', () => {
	const field = (name: string) => questionEntryFields.find((candidate) => candidate.name === name);

	it('shows the scoring fields for scorable types and the display fields for theirs', () => {
		expect(questionEntryFields.filter(candidate => candidate.name === 'scoreQuestion').flatMap(candidate => candidate.displayOptions?.show?.type ?? [])).toEqual(SCORING_TYPES);
		expect(field('points')?.displayOptions?.show).toEqual({
			type: SCORING_TYPES,
			scoreQuestion: [true],
		});
		expect(field('correctBoolean')?.displayOptions?.show).toEqual({
			type: ['yes-no'],
			scoreQuestion: [true],
		});
		expect(field('correctMinimum')?.displayOptions?.show).toEqual({
			type: ['number'],
			scoreQuestion: [true],
		});
		expect(field('chartType')?.displayOptions?.show?.type).toEqual(CHART_TYPES);
		expect(field('textDisplay')?.displayOptions?.show?.type).toEqual(TEXT_DISPLAY_TYPES);
		expect(CHART_TYPES).not.toEqual(
			expect.arrayContaining(['email', 'number', 'matrix', 'text-rating']),
		);
	});

	it('puts the Correct toggle on answer options only, without a condition that would drop it', () => {
		const rows = (name: string) =>
			((field(name)?.options?.[0] as { values: INodeProperties[] }).values ?? []).map(
				(value) => value.name,
			);
		expect(rows('options')).toContain('correct');
		expect(rows('matrixRows')).not.toContain('correct');
		const correct = (
			field('options')?.options?.[0] as { values: INodeProperties[] }
		).values.find((value) => value.name === 'correct');
		expect(correct?.displayOptions).toBeUndefined();
	});

	it('has no JSON field left in any question form', () => {
		expect(JSON.stringify(questionEntryFields)).not.toMatch(/"type":"json"/);
		expect(JSON.stringify(questionFields)).not.toMatch(/"type":"json"/);
	});
});

describe('Update → Add Question takes the same scoring', () => {
	it('sends option refs and correct_option_ids on the add operation', async () => {
		const body = (
			await buildQuestionAddIntoBody.call(
				context({
					type: 'single-choice',
					question: 'Best tool?',
					options: options(['n8n', true], 'Other'),
					scoreQuestion: true,
					position: 'end',
				}) as never,
				{ url: '' } as IHttpRequestOptions,
			)
		).body as IDataObject;
		expect(body.question_operations).toEqual([
			{
				op: 'add',
				position: { type: 'end' },
				question: {
					type: 'single-choice',
					question: 'Best tool?',
					options: [{ label: 'n8n', ref: 'option-1' }, 'Other'],
					scoring: { enabled: true, points: 1, correct_option_ids: ['option-1'] },
				},
			},
		]);
	});
});

describe('Update → Update Question sends partial scoring', () => {
	async function update(updateFields: IDataObject, correctOptionIds?: unknown) {
		const body = (
			await buildQuestionUpdateIntoBody.call(
				context({ questionId: 'q_capital', updateFields, correctOptionIds }) as never,
				{ url: '' } as IHttpRequestOptions,
			)
		).body as IDataObject;
		return (body.question_operations as IDataObject[])[0].changes;
	}

	it('sends only the scoring fields that were added', async () => {
		expect(await update({ points: 4 })).toEqual({ scoring: { points: 4 } });
		expect(await update({ scoreQuestion: false })).toEqual({ scoring: { enabled: false } });
		expect(await update({}, ['opt_1a2b', 'opt_1a2b', ' '])).toEqual({
			scoring: { correct_option_ids: ['opt_1a2b'] },
		});
		expect(await update({ correctBoolean: 'no', explanation: 'It is not.' })).toEqual({
			scoring: { correct_boolean: false, explanation: 'It is not.' },
		});
		expect(await update({ correctMinimum: 1, correctMaximum: 3 })).toEqual({
			scoring: { numeric_range: { min: 1, max: 3 } },
		});
	});

	it.each([true, false])('updates only the explicit voting switch (%s)', async (votingEnabled) => {
		expect(await update({ votingEnabled })).toEqual({
			presentation: { voting_enabled: votingEnabled },
		});
	});

	it('sends the display fields as a presentation patch', async () => {
		expect(await update({ chartType: 'column' })).toEqual({
			presentation: { chart_type: 'column' },
		});
		expect(await update({ textDisplay: 'cards' })).toEqual({
			presentation: { text_display: 'cards' },
		});
	});

	it('refuses one end of a number range alone', async () => {
		await expect(update({ correctMinimum: 1 })).rejects.toThrow(
			/both "Correct Minimum" and "Correct Maximum"/,
		);
	});

	it('offers Correct Answers as a row dropdown of the chosen question options', () => {
		const builder = properties.find((field) => field.name === 'questionOperations');
		const row = (builder?.options?.[0] as { values: INodeProperties[] }).values;
		const correct = row.find((field) => field.name === 'correctOptionIds');
		expect(correct?.type).toBe('multiOptions');
		expect(correct?.typeOptions?.loadOptionsMethod).toBe('getBuilderQuestionOptions');
		expect(correct?.typeOptions?.loadOptionsDependsOn).toEqual([
			'surveyId.value',
			'&questionId',
			'&field',
		]);
		expect(correct?.displayOptions?.show?.op).toEqual(['update']);
	});

	it('builds an Update builder row with Correct Answers into one PATCH', async () => {
		const parameters: IDataObject = {
			mode: 'manual',
			editInput: 'builder',
			questionOperations: {
				change: [
					{
						op: 'update',
						questionId: 'q_capital',
						correctOptionIds: ['opt_paris'],
						updateFields: { points: 2 },
					},
				],
			},
		};
		const result = await buildUpdateIntoBody.call(
			context(parameters) as never,
			{
				url: '',
				body: { mode: 'manual' },
			} as IHttpRequestOptions,
		);
		expect((result.body as IDataObject).question_operations).toEqual([
			{
				op: 'update',
				question_id: 'q_capital',
				changes: { scoring: { points: 2, correct_option_ids: ['opt_paris'] } },
			},
		]);
	});
});
