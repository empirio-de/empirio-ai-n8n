import { NodeHelpers } from 'n8n-workflow';
import type { INodeParameters, INodeProperties } from 'n8n-workflow';
import { describe, expect, it } from 'vitest';

import { EmpirioAi } from '../nodes/EmpirioAi/EmpirioAi.node';
import { answerOptionFields } from '../nodes/EmpirioAi/AnswerOptionDescription';
import { logicRuleFields } from '../nodes/EmpirioAi/LogicRuleDescription';
import { questionFields } from '../nodes/EmpirioAi/QuestionDescription';
import { translationFields } from '../nodes/EmpirioAi/TranslationDescription';
import {
	buildLogicRuleAddIntoBody,
	buildLogicRuleDeleteIntoBody,
	buildOptionAddIntoBody,
	buildOptionDeleteIntoBody,
	buildOptionRenameIntoBody,
	buildQuestionAddIntoBody,
	buildQuestionDeleteIntoBody,
	buildQuestionTranslationIntoBody,
	buildQuestionUpdateIntoBody,
	buildSurveyTranslationIntoBody,
} from '../nodes/EmpirioAi/GenericFunctions';

const nodeDescription = new EmpirioAi().description;
const { properties } = nodeDescription;

/**
 * The single-edit forms that Survey → Update's builder turns into rows. The node
 * no longer offers them as resources, so the resource/operation selectors their
 * `displayOptions` are written against are stated here.
 */
const selector = (values: string[], name: string, resource?: string): INodeProperties => ({
	displayName: name,
	name,
	type: 'options',
	default: values[0],
	options: values.map((value) => ({ name: value, value })),
	...(resource ? { displayOptions: { show: { resource: [resource] } } } : {}),
});
const formDescription = {
	...nodeDescription,
	properties: [
		selector(['question', 'answerOption', 'logicRule', 'translation'], 'resource'),
		selector(['create', 'delete', 'update'], 'operation', 'question'),
		selector(['create', 'delete', 'rename'], 'operation', 'answerOption'),
		selector(['create', 'delete'], 'operation', 'logicRule'),
		selector(['updateQuestion', 'updateSurvey'], 'operation', 'translation'),
		...questionFields,
		...answerOptionFields,
		...logicRuleFields,
		...translationFields,
	],
};

/**
 * A context serving parameters the way n8n really does.
 *
 * The distinction this file exists for: n8n does **not** hand a `preSend` the
 * parameters as stored. `Workflow`'s constructor rewrites them through
 * `NodeHelpers.getNodeParameters(…, returnNoneDisplayed: false)`, which deletes
 * every parameter whose `displayOptions` do not match the current form — so a
 * question form for a `single-choice` question has no `matrixRows` at all, not
 * a `matrixRows` holding its default. `getNodeParameter` then throws
 * "Could not get parameter" for a name that is gone unless a fallback is given.
 *
 * A hand-built object of every field would hide exactly that, which is why the
 * resolver runs here for real.
 */
function contextFor(stored: Record<string, unknown>) {
	const resolved = NodeHelpers.getNodeParameters(
		formDescription.properties,
		stored as INodeParameters,
		true,
		false,
		{ typeVersion: 1 } as never,
		formDescription,
	) as Record<string, unknown>;

	return {
		getNodeParameter: (name: string, fallback?: unknown) => {
			const path = name.split('.');
			let node: unknown = resolved;
			for (const step of path) {
				if (node === null || typeof node !== 'object' || !(step in node)) {
					if (fallback === undefined) {
						throw new Error(`Could not get parameter "${name}"`);
					}
					return fallback;
				}
				node = (node as Record<string, unknown>)[step];
			}
			return node === undefined ? fallback : node;
		},
		getNode: () => ({ name: 'empirio.ai' }),
	};
}

const run = async (
	action: typeof buildQuestionAddIntoBody,
	stored: Record<string, unknown>,
): Promise<Record<string, unknown>> => {
	const options = await (
		action as unknown as (
			this: unknown,
			o: { body: Record<string, unknown> },
		) => Promise<{ body: Record<string, unknown> }>
	).call(contextFor(stored), { body: {} });
	return options.body;
};

const SURVEY = { mode: 'id', value: '3f8d4b21-7a95-4c6e-89b1-2d5e7f1c9a34' };
const QUESTION_ID = 'q_a3f8d1b24e5c4c2a9d110f8b7e6a1c42';

describe('question:create', () => {
	const stored = (over: Record<string, unknown> = {}) => ({
		resource: 'question',
		operation: 'create',
		surveyId: SURVEY,
		type: 'single-choice',
		question: 'How did you hear about us?',
		options: { entry: [{ label: 'Search' }, { label: 'A friend' }] },
		...over,
	});

	it('builds one add operation from the form', async () => {
		expect(await run(buildQuestionAddIntoBody, stored())).toEqual({
			mode: 'manual',
			question_operations: [
				{
					op: 'add',
					position: { type: 'end' },
					question: {
						type: 'single-choice',
						question: 'How did you hear about us?',
						options: ['Search', 'A friend'],
						scoring: { enabled: false },
					},
				},
			],
		});
	});

	// One per shape of the question form, because each shows a different set of
	// fields and therefore resolves to a different set of parameters. A read of
	// a field this type does not display is the failure being guarded.
	it.each([
		['a rating question', { type: 'rating', question: 'How was it?', max: 5, options: {} }],
		['a scale question', { type: 'scale', question: 'How likely?', max: 10, options: {} }],
		[
			'a matrix question',
			{
				type: 'matrix',
				question: 'Rate each area',
				options: {},
				matrixRows: { entry: [{ label: 'Delivery' }] },
				matrixColumns: { entry: [{ label: 'Poor' }, { label: 'Good' }] },
			},
		],
		[
			'a text-rating question',
			{
				type: 'text-rating',
				question: 'How was the advice?',
				options: {},
				matrixColumns: { entry: [{ label: 'Poor' }, { label: 'Good' }] },
			},
		],
		[
			'a content block',
			{ type: 'content', question: 'Note', content: 'Two minutes.', options: {} },
		],
		[
			'a privacy question',
			{ type: 'privacy', question: 'Consent', content: 'I agree.', options: {} },
		],
		['a plain text question', { type: 'text', question: 'Your name?', options: {} }],
	])('reads the form of %s without asking for a field it does not show', async (_label, over) => {
		const body = await run(buildQuestionAddIntoBody, stored(over));

		expect(
			(body.question_operations as Array<{ question: { type: string } }>)[0].question.type,
		).toBe((over as { type: string }).type);
	});

	it('sends the surplus of no type, because each form carries only its own fields', async () => {
		const body = await run(
			buildQuestionAddIntoBody,
			stored({
				type: 'rating',
				question: 'How was it?',
				max: 5,
				options: {},
			}),
		);

		expect(
			(body.question_operations as Array<{ question: Record<string, unknown> }>)[0].question,
		).toEqual({ type: 'rating', question: 'How was it?', max: 5 });
	});

	it.each([
		['at the end by default', undefined, { type: 'end' }],
		['at the end when chosen', 'end', { type: 'end' }],
		['at the beginning as index zero', 'start', { type: 'index', value: 0 }],
	])('places the question %s', async (_label, position, expected) => {
		const body = await run(
			buildQuestionAddIntoBody,
			stored(position === undefined ? {} : { position }),
		);

		expect((body.question_operations as Array<{ position: unknown }>)[0].position).toEqual(
			expected,
		);
	});

	it.each(['before', 'after'])('places the question %s another one', async (position) => {
		const body = await run(
			buildQuestionAddIntoBody,
			stored({ position, positionQuestionId: QUESTION_ID }),
		);

		expect((body.question_operations as Array<{ position: unknown }>)[0].position).toEqual({
			type: position,
			question_id: QUESTION_ID,
		});
	});

	it('refuses a relative position with no reference question', async () => {
		await expect(run(buildQuestionAddIntoBody, stored({ position: 'after' }))).rejects.toThrow(
			/Choose the question to place the new one after/,
		);
	});
});

describe('question:update', () => {
	const stored = (updateFields: Record<string, unknown>) => ({
		resource: 'question',
		operation: 'update',
		surveyId: SURVEY,
		questionId: QUESTION_ID,
		updateFields,
	});

	const changesFrom = async (updateFields: Record<string, unknown>) => {
		const body = await run(buildQuestionUpdateIntoBody, stored(updateFields));
		return (body.question_operations as Array<{ changes: unknown }>)[0].changes;
	};

	it('patches only the fields that were added', async () => {
		expect(await changesFrom({ question: '  How satisfied were you?  ' })).toEqual({
			question: 'How satisfied were you?',
		});
	});

	it('can turn the required flag off as well as on', async () => {
		expect(await changesFrom({ required: false })).toEqual({ required: false });
		expect(await changesFrom({ required: true })).toEqual({ required: true });
	});

	it('leaves the required flag alone when it was never added', async () => {
		expect(await changesFrom({ question: 'New wording' })).toEqual({ question: 'New wording' });
	});

	it('turns the subtitle on when one is set, which is what renders it', async () => {
		expect(await changesFrom({ subtitle: 'Only one answer' })).toEqual({
			subtitle: 'Only one answer',
			show_subtitle: true,
		});
	});

	it('turns the subtitle off when removing it, which the empty string alone does not', async () => {
		// An empty subtitle reads to the platform as no subtitle, so on the two
		// multi-select types it puts its own "several answers possible" hint back
		// and switches it on. The flag is what stops respondents seeing one.
		expect(await changesFrom({ clearSubtitle: true, subtitle: 'ignored' })).toEqual({
			subtitle: '',
			show_subtitle: false,
		});
	});

	it('refuses an edit that would change nothing', async () => {
		await expect(changesFrom({})).rejects.toThrow(/Add at least one field to change/);
	});
});

describe('question:delete', () => {
	it('builds one delete operation', async () => {
		expect(
			await run(buildQuestionDeleteIntoBody, {
				resource: 'question',
				operation: 'delete',
				surveyId: SURVEY,
				questionId: QUESTION_ID,
			}),
		).toEqual({
			mode: 'manual',
			question_operations: [{ op: 'delete', question_id: QUESTION_ID }],
		});
	});
});

/**
 * `welcome_page.enabled` and `end_page.enabled` are required on `survey_create`
 * and optional on the edit — only the edit schema is `.partial()`. A collection
 * cannot mark one of its options required, so the create path fills the key.
 *
 * Measured against the live API before this was written: a create carrying
 * `end_page: { title: "Danke!" }` is refused with `end_page.enabled: expected
 * boolean, received undefined`, and the same body on an update is accepted.
 */
describe('the page sections on create', () => {
	const preSendFor = (collection: string, option: string) => {
		const parent = properties.find((candidate) => candidate.name === collection);
		const field = ((parent?.options ?? []) as Array<Record<string, never>>).find(
			(candidate: { name?: string }) => candidate.name === option,
		) as { routing?: { send?: { preSend?: unknown[] } } } | undefined;
		return (field?.routing?.send?.preSend ?? [])[0] as (
			this: unknown,
			o: { body: Record<string, unknown> },
		) => Promise<{ body: Record<string, Record<string, unknown>> }>;
	};

	const send = async (collection: string, option: string, collected: Record<string, unknown>) =>
		(await preSendFor(collection, option).call({ getNodeParameter: () => collected }, { body: {} }))
			.body;

	it.each([
		['welcomePage', 'welcome_page'],
		['endPage', 'end_page'],
	])('fills %s.enabled on a create that did not set it', async (option, section) => {
		expect(await send('additionalFields', option, { title: 'Danke!' })).toEqual({
			[section]: { enabled: true, title: 'Danke!' },
		});
	});

	it.each([
		['welcomePage', 'welcome_page'],
		['endPage', 'end_page'],
	])('lets an author switch %s off on a create', async (option, section) => {
		expect(await send('additionalFields', option, { enabled: false, title: 'x' })).toEqual({
			[section]: { enabled: false, title: 'x' },
		});
	});

	it.each([
		['welcomePage', 'welcome_page'],
		['endPage', 'end_page'],
	])('does not invent %s.enabled on an update', async (option, section) => {
		// The edit schema is partial, so an unasked-for `enabled` would be a
		// change the author never made.
		expect(await send('updateFields', option, { title: 'Danke!' })).toEqual({
			[section]: { title: 'Danke!' },
		});
	});
});

describe('answerOption', () => {
	const stored = (operation: string, over: Record<string, unknown> = {}) => ({
		resource: 'answerOption',
		operation,
		surveyId: SURVEY,
		questionId: QUESTION_ID,
		optionId: 'opt_fa915b28',
		label: 'Social media',
		...over,
	});

	it('renames an option, keeping its identity', async () => {
		expect(await run(buildOptionRenameIntoBody, stored('rename'))).toEqual({
			mode: 'manual',
			option_operations: [
				{
					op: 'rename',
					question_id: QUESTION_ID,
					option_id: 'opt_fa915b28',
					label: 'Social media',
				},
			],
		});
	});

	it('names the list only when it is not the default one', async () => {
		const body = await run(
			buildOptionRenameIntoBody,
			stored('rename', { field: 'matrix_rows' }),
		);

		expect((body.option_operations as Array<{ field?: string }>)[0].field).toBe('matrix_rows');
	});

	it('leaves the list off when it is the default, so an older workflow is unchanged', async () => {
		const body = await run(buildOptionRenameIntoBody, stored('rename', { field: 'options' }));

		expect((body.option_operations as Array<Record<string, unknown>>)[0]).not.toHaveProperty(
			'field',
		);
	});

	it('deletes an option', async () => {
		expect(await run(buildOptionDeleteIntoBody, stored('delete'))).toEqual({
			mode: 'manual',
			option_operations: [{ op: 'delete', question_id: QUESTION_ID, option_id: 'opt_fa915b28' }],
		});
	});

	it('carries an image on a rename when one is given', async () => {
		const body = await run(
			buildOptionRenameIntoBody,
			stored('rename', { imageUrl: 'https://www.empirio.ai/b.png' }),
		);

		expect((body.option_operations as Array<{ image_url: string }>)[0].image_url).toBe(
			'https://www.empirio.ai/b.png',
		);
	});

	it.each([
		['no option', 'optionId', /answer option/],
		['no wording', 'label', /new wording/],
	])('refuses a rename with %s', async (_label, blank, message) => {
		await expect(
			run(buildOptionRenameIntoBody, stored('rename', { [blank]: '  ' })),
		).rejects.toThrow(message);
	});

	it('still adds an option the way it did before the list selector existed', async () => {
		expect(await run(buildOptionAddIntoBody, stored('create'))).toEqual({
			mode: 'manual',
			option_operations: [{ op: 'add', question_id: QUESTION_ID, label: 'Social media' }],
		});
	});
});

describe('logicRule', () => {
	const stored = (over: Record<string, unknown> = {}) => ({
		resource: 'logicRule',
		operation: 'create',
		surveyId: SURVEY,
		questionId: QUESTION_ID,
		condition: 'equals',
		action: 'show-question',
		optionValues: ['opt_fa915b28'],
		targetQuestionId: 'q_2d25042bd1f44a7f8c9e0b1a2c3d4e5f',
		...over,
	});

	const ruleFrom = async (over: Record<string, unknown> = {}) => {
		const body = await run(buildLogicRuleAddIntoBody, stored(over));
		return (body.logic_rule_operations as Array<{ rule: unknown }>)[0].rule;
	};

	it('builds a rule from the four lists and the chosen answers', async () => {
		expect(await ruleFrom()).toEqual({
			question_id: QUESTION_ID,
			condition: 'equals',
			values: ['opt_fa915b28'],
			action: 'show-question',
			target_question_id: 'q_2d25042bd1f44a7f8c9e0b1a2c3d4e5f',
		});
	});

	it('takes a typed value for a question with no answer list', async () => {
		const rule = (await ruleFrom({
			optionValues: [],
			value: 'true',
			action: 'end-survey',
		})) as { values: string[] };

		expect(rule.values).toEqual(['true']);
	});

	it.each(['is-set', 'is-not-set'])(
		'sends %s on a question source with no compared values, whatever was typed',
		async (condition) => {
			expect(await ruleFrom({ condition, value: 'stale' })).toEqual({
				question_id: QUESTION_ID,
				condition,
				values: [],
				action: 'show-question',
				target_question_id: 'q_2d25042bd1f44a7f8c9e0b1a2c3d4e5f',
			});
		},
	);

	it('labels the presence checks per source: answered for a question, set for a URL parameter', () => {
		const conditions = logicRuleFields.filter((field) => field.name === 'condition');
		const labels = (source: string) =>
			Object.fromEntries(
				(conditions.find((field) => field.displayOptions?.show?.sourceType?.includes(source))
					?.options as Array<{ name: string; value: string }>).map((option) => [option.value, option.name]),
			);
		expect(labels('question')).toMatchObject({ 'is-set': 'Is Answered', 'is-not-set': 'Is Not Answered' });
		expect(labels('url')).toMatchObject({ 'is-set': 'Is Set (URL Parameter)', 'is-not-set': 'Is Not Set (URL Parameter)' });
	});

	it('leaves the target off an action that acts on no second question', async () => {
		expect(
			await ruleFrom({ action: 'end-survey', condition: 'contains', value: 'refund' }),
		).not.toHaveProperty('target_question_id');
	});

	it.each([
		['no value at all', { optionValues: [], action: 'end-survey' }, /at least one answer/],
		[
			'a free-text comparison with no value',
			{ condition: 'contains', action: 'end-survey' },
			/Fill in the value/,
		],
		[
			'a rule that acts on the question it watches',
			{ targetQuestionId: QUESTION_ID },
			/cannot act on the question it watches/,
		],
	])('refuses %s', async (_label, over, message) => {
		await expect(run(buildLogicRuleAddIntoBody, stored(over))).rejects.toThrow(message);
	});

	it('deletes a rule by its identifier', async () => {
		expect(
			await run(buildLogicRuleDeleteIntoBody, {
				resource: 'logicRule',
				operation: 'delete',
				surveyId: SURVEY,
				ruleId: 'rule_7c1e5a90',
			}),
		).toEqual({
			mode: 'manual',
			logic_rule_operations: [{ op: 'delete', rule_id: 'rule_7c1e5a90' }],
		});
	});
});

describe('translation', () => {
	it('nests the survey copy under its language', async () => {
		expect(
			await run(buildSurveyTranslationIntoBody, {
				resource: 'translation',
				operation: 'updateSurvey',
				surveyId: SURVEY,
				locale: 'de-DE',
				text: {
					title: 'Kundenzufriedenheit',
					welcomePage: { title: 'Willkommen', description: '  ' },
					endPage: { description: 'Danke', customButtonText: 'Zur Website' },
					confirmation: { subject: 'Danke', body: 'Hallo {{answer:q_name}}\nbis bald' },
				},
				status: 'ai_generated',
			}),
		).toEqual({
			mode: 'manual',
			translations: {
				metadata: {
					'de-DE': {
						title: 'Kundenzufriedenheit',
						welcome_page: { title: 'Willkommen' },
						end_page: { description: 'Danke', custom_button_text: 'Zur Website' },
						confirmation: { subject: 'Danke', body: 'Hallo {{answer:q_name}}\nbis bald' },
						status: 'ai_generated',
					},
				},
			},
		});
	});

	it.each([
		[{}, { confirmation: { subject: '', body: '' } }],
		[{ title: 'Titel' }, { title: 'Titel', confirmation: { subject: '', body: '' }, status: 'reviewed' }],
	])('removes the language\'s own confirmation texts with %j, a status only beside real text', async (extra, entry) => {
		expect(
			await run(buildSurveyTranslationIntoBody, {
				resource: 'translation',
				operation: 'updateSurvey',
				surveyId: SURVEY,
				locale: 'de-DE',
				text: { ...extra, confirmation: { subject: 'Ignored', removeOwnTexts: true } },
				status: 'reviewed',
			}),
		).toEqual({ mode: 'manual', translations: { metadata: { 'de-DE': entry } } });
	});

	it('pairs each answer label with its own option, not with a position', async () => {
		// Two parallel lists would pair by position, and the first reorder gives
		// the wrong option the wrong wording without a word about it.
		const body = await run(buildQuestionTranslationIntoBody, {
			resource: 'translation',
			operation: 'updateQuestion',
			surveyId: SURVEY,
			locale: 'de-DE',
			questionId: QUESTION_ID,
			text: { question: 'Woher kennen Sie uns?' },
			optionLabels: { label: [{ optionId: 'opt_fa915b28', label: 'Social Media' }] },
			status: 'reviewed',
		});

		expect(
			(body.translations as Record<string, Record<string, Record<string, unknown>>>).questions[
				'de-DE'
			][QUESTION_ID],
		).toEqual({
			question: 'Woher kennen Sie uns?',
			options: { opt_fa915b28: 'Social Media' },
			status: 'reviewed',
		});
	});

	it('defaults the provenance to machine translated', async () => {
		// Omitted, the platform records "checked by a person" — wrong for the
		// likeliest workflow here, a translation service feeding empirio.ai.
		const body = await run(buildSurveyTranslationIntoBody, {
			resource: 'translation',
			operation: 'updateSurvey',
			surveyId: SURVEY,
			locale: 'de-DE',
			text: { title: 'Titel' },
		});

		expect(
			(body.translations as Record<string, Record<string, Record<string, unknown>>>).metadata[
				'de-DE'
			].status,
		).toBe('ai_generated');
	});

	it('refuses a half-filled answer row rather than writing an empty label', async () => {
		await expect(
			run(buildQuestionTranslationIntoBody, {
				resource: 'translation',
				operation: 'updateQuestion',
				surveyId: SURVEY,
				locale: 'de-DE',
				questionId: QUESTION_ID,
				text: {},
				optionLabels: { label: [{ optionId: 'opt_fa915b28', label: '   ' }] },
			}),
		).rejects.toThrow(/Answer 1 needs both/);
	});

	it('refuses a run with nothing to translate', async () => {
		await expect(
			run(buildSurveyTranslationIntoBody, {
				resource: 'translation',
				operation: 'updateSurvey',
				surveyId: SURVEY,
				locale: 'de-DE',
				text: {},
			}),
		).rejects.toThrow(/at least one piece of text/);
	});
});

describe('URL parameter logic', () => {
	const input = {
		resource: 'logicRule',
		operation: 'create',
		surveyId: SURVEY,
		sourceType: 'url',
		urlParam: 'segment',
		questionId: QUESTION_ID,
		condition: 'equals',
		urlValues: [' opt_fa915b28 ', 'VIP'],
		optionValues: ['stale'],
		action: 'show-question',
		targetQuestionId: 'q_target',
	};
	it('sends one source and preserves literal URL values without question option IDs', async () => {
		const body = await run(buildLogicRuleAddIntoBody, input);
		expect(body.logic_rule_operations).toEqual([
			{
				op: 'add',
				rule: {
					url_param: 'segment',
					condition: 'equals',
					values: [' opt_fa915b28 ', 'VIP'],
					action: 'show-question',
					target_question_id: 'q_target',
				},
			},
		]);
	});
	it.each(['is-set', 'is-not-set'])(
		'sends no compared values for %s and targets pages',
		async (condition) => {
			const body = await run(buildLogicRuleAddIntoBody, {
				...input,
				condition,
				action: 'hide-page',
				targetPageId: 'page_a',
			});
			expect(body.logic_rule_operations).toEqual([
				{
					op: 'add',
					rule: {
						url_param: 'segment',
						condition,
						values: [],
						action: 'hide-page',
						target_page_id: 'page_a',
					},
				},
			]);
		},
	);
	it.each(['skip-to', 'end-survey'])('sends URL navigation action %s with only its required target', async action => {
		const body = await run(buildLogicRuleAddIntoBody, { ...input, action: action });
		expect(body.logic_rule_operations).toEqual([{ op: 'add', rule: {
			url_param: 'segment', condition: 'equals', values: input.urlValues, action,
			...(action === 'skip-to' ? { target_question_id: 'q_target' } : {}),
		} }]);
	});
});
