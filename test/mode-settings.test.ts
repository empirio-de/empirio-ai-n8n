import {
	NodeHelpers,
	type IDataObject,
	type IHttpRequestOptions,
	type INodeParameters,
	type INodeProperties,
} from 'n8n-workflow';
import { describe, expect, it } from 'vitest';

import { EmpirioAi } from '../nodes/EmpirioAi/EmpirioAi.node';
import {
	buildQuestionsIntoBody,
	setSettingsCardIntoBody,
} from '../nodes/EmpirioAi/GenericFunctions';
import { createMockContext, visibleFields } from './helpers';

const description = new EmpirioAi().description;
const { properties } = description;

type Variant = 'create' | 'update';
const parentOf = (variant: Variant) => (variant === 'create' ? 'additionalFields' : 'updateFields');

function collectionOptions(parameters: Record<string, unknown>, name: string): INodeProperties[] {
	const field = visibleFields(properties, parameters).find((candidate) => candidate.name === name);
	if (!field) throw new Error(`No field ${name}`);
	return field.options as INodeProperties[];
}

const tabs = (variant: Variant) =>
	collectionOptions(
		{ resource: 'survey', operation: variant, ...(variant === 'update' ? { mode: 'manual' } : {}) },
		parentOf(variant),
	);
const cards = (variant: Variant) =>
	tabs(variant).find((field) => field.name === 'settings')!.options as INodeProperties[];
const card = (variant: Variant, name: string) => cards(variant).find((field) => field.name === name)!;
const cardFields = (variant: Variant, name: string) => card(variant, name).options as INodeProperties[];
/** The fields of an API object inside a card (`settings.mode.quiz`), a collection of its own. */
const groupFields = (variant: Variant, name: string, group: string) =>
	cardFields(variant, name).find((field) => field.name === group)!.options as INodeProperties[];

/** Run one card's preSend over a body, the way the Settings tab runs it. */
async function section(variant: Variant, cardName: string, value: IDataObject, body: IDataObject = {}) {
	const parent = parentOf(variant);
	const { context } = createMockContext({
		parameters: { [parent]: { settings: { [cardName]: value } } },
	});
	const result = await setSettingsCardIntoBody(
		`${parent}.settings.${cardName}`,
		cardName,
		variant,
	).call(context, { url: '', body: { ...body } } as IHttpRequestOptions);
	return result.body as IDataObject;
}

/** What n8n keeps of a stored card once it applies the fields' display rules. */
function kept(variant: Variant, cardName: string, value: IDataObject): IDataObject {
	const parent = parentOf(variant);
	const parameters = NodeHelpers.getNodeParameters(
		properties,
		{
			resource: 'survey',
			operation: variant,
			mode: 'manual',
			[parent]: { settings: { [cardName]: value } },
		} as INodeParameters,
		false,
		false,
		{ typeVersion: 1 },
		description,
	) as IDataObject;
	return (((parameters[parent] as IDataObject)?.settings as IDataObject)?.[cardName] ?? {}) as IDataObject;
}

const QUESTIONS = [
	{ type: 'text', question: 'Name?' },
	{ type: 'email', question: 'Email?' },
	{ type: 'single-choice', question: 'Plan?', options: ['A', 'B'] },
];

describe('the Settings tab as the web UI cards', () => {
	it.each(['create', 'update'] as const)('offers the cards in the web UI order on %s', (variant) => {
		expect(cards(variant).map((field) => field.name)).toEqual([
			'mode',
			'general',
			'participation',
			'language',
			'notifications',
			'urlParams',
		]);
		expect(cards(variant).map((field) => field.displayName)).toEqual([
			'Mode',
			'General',
			'Participation',
			'Language',
			'Notifications',
			'URL Parameters',
		]);
		for (const field of cards(variant)) {
			expect(field.type, field.name).toBe('collection');
			expect(JSON.stringify(field), field.name).not.toMatch(/"type":"json"/);
		}
	});

	it.each(['create', 'update'] as const)('lists every card field in the web UI order on %s', (variant) => {
		const names = (name: string) => cardFields(variant, name).map((field) => field.name);
		const inside = (name: string, group: string) =>
			groupFields(variant, name, group).map((field) => field.name);
		const update = variant === 'update';
		// Every object of the API is a collection of the same name in camelCase.
		expect(names('mode')).toEqual(['surveyMode', 'quiz', 'live']);
		expect(inside('mode', 'quiz')).toEqual([
			'timeLimitSeconds',
			'timeLimitMinutes',
			'reveal',
			'showScore',
			'passThreshold',
			...(update ? ['removePassThreshold'] : []),
			'passedText',
			'failedText',
		]);
		expect(inside('mode', 'live')).toEqual([
			'durationSeconds',
			'durationMinutes',
			'showRoomCode',
			'presentationBeforeParticipation',
			'presentationAfterParticipation',
		]);
		expect(names('general')).toEqual(['title', 'autoAdvance']);
		expect(names('participation')).toEqual(['schedule', 'responseLimit', 'oncePerBrowser']);
		expect(inside('participation', 'schedule')).toEqual(['enabled', 'startAt', 'endAt']);
		// `maxResponses`, not the API's `limit`: n8n's linter holds a number named
		// `limit` to the pagination limit's default and description.
		expect(inside('participation', 'responseLimit')).toEqual(['enabled', 'maxResponses', 'closedText']);
		expect(inside('participation', 'oncePerBrowser')).toEqual(['enabled']);
		expect(names('language')).toEqual(['masterLocale', 'multiLanguageEnabled', 'additionalLocales']);
		// Team notifications and the participant confirmation are one card, as in the web UI.
		expect(names('notifications')).toEqual(['newResponse', 'confirmation']);
		expect(inside('notifications', 'newResponse')).toEqual([
			'enabled',
			'frequency',
			...(update ? ['recipientUserIds'] : []),
		]);
		expect(inside('notifications', 'confirmation')).toEqual([
			'enabled',
			update ? 'emailQuestionId' : 'emailQuestionPosition',
			'subject',
			'body',
			...(update ? ['useStandardText'] : []),
		]);
		expect(names('urlParams')).toEqual(['incoming', 'outgoing']);
		expect(inside('urlParams', 'incoming')).toEqual(['parameters']);
		expect(inside('urlParams', 'outgoing')).toEqual(['action', 'url', 'delaySeconds', 'parameters']);
	});

	it('uses the web UI labels', () => {
		const labels = (name: string) => cardFields('update', name).map((field) => field.displayName);
		const inside = (name: string, group: string) =>
			groupFields('update', name, group).map((field) => field.displayName);
		expect(labels('mode')).toEqual(['Survey Mode', 'Quiz', 'Live Poll']);
		expect(inside('mode', 'quiz')).toEqual([
			'Time Limit',
			'Time Limit (Minutes)',
			'Show Feedback',
			'Show Score',
			'Passing Threshold (%)',
			'Remove Passing Threshold',
			'Text When Passed',
			'Text When Not Passed',
		]);
		expect(inside('mode', 'live')).toEqual([
			'Session Time Limit',
			'Session Time Limit (Minutes)',
			'Show Room Code in the Presentation',
			'Show Presentation Before Participation',
			'Show Presentation After Participation',
		]);
		expect(labels('general')).toEqual(['Title', 'Auto-Advance to Next Question']);
		expect(inside('participation', 'schedule')).toEqual(['Set Duration', 'Start Date & Time', 'End Date & Time']);
		expect(inside('participation', 'responseLimit')).toEqual([
			'Limit Number of Responses',
			'Maximum',
			'Text When Full',
		]);
		expect(inside('participation', 'oncePerBrowser')).toEqual(['One Response per Browser']);
		expect(labels('language')).toEqual(['Participation Language', 'Multi-Language', 'Additional Languages']);
		expect(inside('notifications', 'newResponse')).toEqual([
			'New Response',
			'Frequency',
			'Team Recipient Names or IDs',
		]);
		expect(inside('notifications', 'confirmation')).toEqual([
			'Confirmation to Participants',
			'Email Question Name or ID',
			'Subject',
			'Message',
			'Use the Standard Text',
		]);
		expect(labels('urlParams')).toEqual(['Incoming', 'Outgoing']);
		expect(inside('urlParams', 'incoming')).toEqual(['Incoming Parameters']);
		expect(inside('urlParams', 'outgoing')).toEqual([
			'Target Address After Submitting',
			'Target Address',
			'Redirect After (Seconds)',
			'Outgoing Parameters',
		]);
	});

	it('picks questions by position on Create and from the draft on Update', () => {
		const create = groupFields('create', 'notifications', 'confirmation');
		expect(create.find((field) => field.name === 'emailQuestionPosition')?.type).toBe('number');
		expect(
			groupFields('create', 'notifications', 'newResponse').find((field) => field.name === 'recipientUserIds'),
		).toBeUndefined();
		const update = groupFields('update', 'notifications', 'confirmation');
		expect(update.find((field) => field.name === 'emailQuestionId')?.typeOptions?.loadOptionsMethod).toBe(
			'getEmailQuestions',
		);
		expect(
			groupFields('update', 'notifications', 'newResponse').find((field) => field.name === 'recipientUserIds')
				?.typeOptions?.loadOptionsMethod,
		).toBe('getCollaborators');
	});

	it('offers the time limits like the web UI: no limit, 5, 10 or 15 minutes, or custom minutes', () => {
		for (const variant of ['create', 'update'] as const) {
			for (const [group, choice, minutes] of [
				['quiz', 'timeLimitSeconds', 'timeLimitMinutes'],
				['live', 'durationSeconds', 'durationMinutes'],
			]) {
				const fields = groupFields(variant, 'mode', group);
				const options = fields.find((field) => field.name === choice)!.options as Array<{ value: string }>;
				expect(options.map((option) => option.value)).toEqual(['none', '300', '600', '900', 'custom']);
				expect(fields.find((field) => field.name === minutes)?.displayOptions?.show).toMatchObject({
					[choice]: ['custom'],
				});
			}
		}
	});
});

describe('the web UI dependencies, as n8n applies them', () => {
	const quiz = { timeLimitSeconds: 'none', reveal: 'end', showScore: false, passThreshold: 60, passedText: 'Yes' };
	const live = { durationSeconds: 'none', showRoomCode: false };

	it('shows the quiz options only for a quiz and the live options only for a live poll on Create', () => {
		expect(kept('create', 'mode', { surveyMode: 'quiz', quiz, live })).toEqual({ surveyMode: 'quiz', quiz });
		expect(kept('create', 'mode', { surveyMode: 'live', quiz, live })).toEqual({ surveyMode: 'live', live });
		expect(kept('create', 'mode', { surveyMode: 'survey', quiz, live })).toEqual({ surveyMode: 'survey' });
		// Without a mode the new survey is a survey.
		expect(kept('create', 'mode', { quiz, live })).toEqual({});
	});

	it('keeps both on Update until the mode is set to another one', () => {
		expect(kept('update', 'mode', { quiz, live })).toEqual({ quiz, live });
		expect(kept('update', 'mode', { surveyMode: '', quiz, live })).toEqual({ surveyMode: '', quiz, live });
		expect(kept('update', 'mode', { surveyMode: 'quiz', quiz, live })).toEqual({ surveyMode: 'quiz', quiz });
		expect(kept('update', 'mode', { surveyMode: 'survey', quiz, live })).toEqual({ surveyMode: 'survey' });
	});

	it('shows the custom minutes only for Custom, and the pass texts only with a threshold', async () => {
		expect(
			kept('create', 'mode', { surveyMode: 'quiz', quiz: { timeLimitSeconds: '300', timeLimitMinutes: 3 } }),
		).toEqual({ surveyMode: 'quiz', quiz: { timeLimitSeconds: '300' } });
		// No display rule that every n8n version reads can say "Passing Threshold is added",
		// so on Create the builder refuses the texts without it.
		expect(kept('create', 'mode', { surveyMode: 'quiz', quiz: { passedText: 'Yes', failedText: 'No' } })).toEqual({
			surveyMode: 'quiz',
			quiz: { passedText: 'Yes', failedText: 'No' },
		});
		await expect(section('create', 'mode', { surveyMode: 'quiz', quiz: { passedText: 'Yes' } })).rejects.toThrow(
			/"Text When Passed" and "Text When Not Passed" need "Passing Threshold \(%\)"/,
		);
		expect(
			await section('create', 'mode', { surveyMode: 'quiz', quiz: { passThreshold: 60, passedText: 'Yes' } }),
		).toEqual({
			settings: { mode: { survey_mode: 'quiz', quiz: { pass_threshold: 60, passed_text: 'Yes' } } },
		});
		expect(kept('update', 'mode', { quiz: { passedText: 'Yes', failedText: 'No' } })).toEqual({
			quiz: { passedText: 'Yes', failedText: 'No' },
		});
		expect(
			kept('update', 'mode', { quiz: { removePassThreshold: true, passThreshold: 60, passedText: 'Yes' } }),
		).toEqual({ quiz: { removePassThreshold: true } });
	});

	it('uses no display rule an older n8n cannot read', () => {
		expect(JSON.stringify(description.properties)).not.toContain('_cnd');
	});

	/**
	 * n8n shows every dependent field while its parent is an expression (`$fromAI`
	 * included), so a hidden child's value reaches the builder. It is read only
	 * when the parent's evaluated value shows it.
	 */
	it.each(['create', 'update'] as const)(
		'reads a dependent field only for the parent value that shows it on %s',
		async (variant) => {
			const quizFields = { quiz: { reveal: 'end', showScore: false } };
			const liveFields = { live: { showRoomCode: false } };
			expect(await section(variant, 'mode', { surveyMode: 'survey', ...quizFields, ...liveFields })).toEqual({
				settings: { mode: { survey_mode: 'survey' } },
			});
			expect(await section(variant, 'mode', { surveyMode: 'live', ...quizFields, ...liveFields })).toEqual({
				settings: { mode: { survey_mode: 'live', live: { show_room_code: false } } },
			});
			expect(await section(variant, 'mode', { surveyMode: 'quiz', ...quizFields, ...liveFields })).toEqual({
				settings: {
					mode: { survey_mode: 'quiz', quiz: { reveal: 'end', show_solutions: true, show_score: false } },
				},
			});
			expect(
				await section(variant, 'language', { multiLanguageEnabled: false, additionalLocales: ['fr-FR'] }),
			).toEqual({ settings: { language: { multi_language_enabled: false } } });
			expect(
				await section(variant, 'notifications', {
					newResponse: { enabled: false, frequency: 'daily' },
					confirmation: { enabled: false, subject: 'Hi' },
				}),
			).toEqual({
				settings: {
					notifications: {
						new_response: { enabled: false },
						...(variant === 'update' ? { confirmation: { enabled: false } } : {}),
					},
				},
			});
			expect(
				await section(variant, 'urlParams', {
					outgoing: { action: 'redirect', url: 'https://a.example', delaySeconds: 5 },
				}),
			).toEqual({ settings: { url_params: { outgoing: { action: 'redirect', url: 'https://a.example', delay_seconds: 5 } } } });
			expect(
				await section(variant, 'urlParams', {
					outgoing: { action: 'none', url: 'https://a.example', delaySeconds: 5 },
				}),
			).toEqual({ settings: { url_params: { outgoing: { action: 'none' } } } });
		},
	);

	it('leaves out the pass texts while Update removes the passing threshold', async () => {
		expect(
			await section('update', 'mode', {
				quiz: { removePassThreshold: true, passThreshold: 60, passedText: 'Yes', failedText: 'No' },
			}),
		).toEqual({ settings: { mode: { quiz: { pass_threshold: null } } } });
	});

	it.each([
		['participation', { schedule: { enabled: false, startAt: '2026-12-01T00:00:00Z' } }, { schedule: { enabled: false } }],
		[
			'participation',
			{ responseLimit: { enabled: false, maxResponses: 5, closedText: 'Full' } },
			{ responseLimit: { enabled: false } },
		],
		['language', { multiLanguageEnabled: false, additionalLocales: ['fr-FR'] }, { multiLanguageEnabled: false }],
		['notifications', { newResponse: { enabled: false, frequency: 'daily' } }, { newResponse: { enabled: false } }],
		[
			'notifications',
			{ confirmation: { enabled: false, subject: 'Hi', body: 'Thanks' } },
			{ confirmation: { enabled: false } },
		],
		[
			'urlParams',
			{ outgoing: { action: 'none', url: 'https://example.com', delaySeconds: 5 } },
			{ outgoing: { action: 'none' } },
		],
		[
			'urlParams',
			{ outgoing: { action: 'own_button', url: 'https://example.com', delaySeconds: 5 } },
			{ outgoing: { action: 'own_button', url: 'https://example.com' } },
		],
	] as const)('hides what a switch turned off hides, on both variants: %s %j', (name, value, expected) => {
		for (const variant of ['create', 'update'] as const) expect(kept(variant, name, value)).toEqual(expected);
	});

	it('needs the switch on Create, and keeps an unset switch open on Update', () => {
		const value = {
			responseLimit: { maxResponses: 5 },
			schedule: { endAt: '2026-12-01T00:00:00Z' },
		};
		expect(kept('create', 'participation', value)).toEqual({ responseLimit: {}, schedule: {} });
		expect(kept('update', 'participation', value)).toEqual(value);
		expect(
			kept('create', 'participation', {
				responseLimit: { ...value.responseLimit, enabled: true },
				schedule: { ...value.schedule, enabled: true },
			}),
		).toEqual({
			responseLimit: { ...value.responseLimit, enabled: true },
			schedule: { ...value.schedule, enabled: true },
		});
		const notifications = { newResponse: { frequency: 'daily' }, confirmation: { subject: 'Hi' } };
		expect(kept('create', 'notifications', notifications)).toEqual({ newResponse: {}, confirmation: {} });
		expect(kept('update', 'notifications', notifications)).toEqual(notifications);
	});

	it('shows the prefill question and Hide Question only for Prefill Question', () => {
		expect(
			kept('update', 'urlParams', {
				incoming: {
					parameters: {
						parameter: [
							{ name: 'utm', use: 'store', questionId: 'q_1', hideWhenPrefilled: true },
							{ name: 'email', use: 'prefill', questionId: 'q_2', hideWhenPrefilled: true },
						],
					},
				},
			}),
		).toEqual({
			incoming: {
				parameters: {
					// `store` is the default, which a saved node leaves out.
					parameter: [
						{ name: 'utm' },
						{ name: 'email', use: 'prefill', questionId: 'q_2', hideWhenPrefilled: true },
					],
				},
			},
		});
	});
});

describe('Create: question positions become refs', () => {
	it('names the questions a setting points at and sends the refs', async () => {
		let body = await section(
			'create',
			'notifications',
			{ confirmation: { enabled: true, emailQuestionPosition: 2, subject: 'Thanks', body: 'We got it.' } },
			{ questions: QUESTIONS.map((question) => ({ ...question })) },
		);
		body = await section(
			'create',
			'urlParams',
			{
				incoming: {
					parameters: {
						parameter: [
							{ name: 'email', use: 'prefill', questionPosition: 2 },
							{ name: 'source', use: 'store' },
						],
					},
				},
				outgoing: {
					action: 'redirect',
					url: 'https://example.com/next',
					parameters: {
						parameter: [
							{ name: 'plan', source: 'answer', questionPosition: 3 },
							{ name: 'src', source: 'url_param', urlParameter: 'source' },
							{ name: 'passed', source: 'quiz_result', quizValue: 'passed' },
							{ name: 'q3_correct', source: 'quiz_correct', questionPosition: 3 },
						],
					},
				},
			},
			body,
		);

		expect(body.settings).toEqual({
			notifications: {
				confirmation: { enabled: true, email_question_id: 'question-2', subject: 'Thanks', body: 'We got it.' },
			},
			url_params: {
				incoming: {
					parameters: [{ name: 'email', question_id: 'question-2' }, { name: 'source' }],
				},
				outgoing: {
					action: 'redirect',
					url: 'https://example.com/next',
					parameters: [
						{ name: 'plan', source: 'answer', source_id: 'question-3' },
						{ name: 'src', source: 'url_param', source_id: 'source' },
						{ name: 'passed', source: 'quiz_result', source_id: 'passed' },
						{ name: 'q3_correct', source: 'quiz_correct', source_id: 'question-3' },
					],
				},
			},
		});
		expect(body).not.toHaveProperty('end_page');
		// One ref per question, however many settings point at it.
		expect((body.questions as IDataObject[]).map((question) => question.ref)).toEqual([
			undefined,
			'question-2',
			'question-3',
		]);
	});

	it('reuses a ref a JSON question already carries and leaves the given list untouched', async () => {
		const questions = [
			{ type: 'email', question: 'Email?', ref: 'contact' },
			{ type: 'text', question: 'x', ref: 'question-2' },
		];
		const body = await section(
			'create',
			'notifications',
			{ confirmation: { enabled: true, emailQuestionPosition: 1, subject: 'S', body: 'B' } },
			{ questions },
		);
		expect(((body.settings as IDataObject).notifications as IDataObject).confirmation).toMatchObject({
			email_question_id: 'contact',
		});
		expect(questions[0]).toEqual({ type: 'email', question: 'Email?', ref: 'contact' });
	});

	it('works with the questions buildQuestionsIntoBody put on the body', async () => {
		const { context } = createMockContext({
			parameters: {
				questionInput: 'builder',
				questionsBuilder: { question: [{ type: 'email', question: 'Email?' }] },
				additionalFields: {
					settings: {
						notifications: { confirmation: { enabled: true, emailQuestionPosition: 1, subject: 'S', body: 'B' } },
					},
				},
			},
		});
		let options = await buildQuestionsIntoBody.call(context, { url: '', body: {} } as IHttpRequestOptions);
		options = await setSettingsCardIntoBody(
			'additionalFields.settings.notifications',
			'notifications',
			'create',
		).call(context, options);
		expect((options.body as IDataObject).questions).toEqual([
			{ type: 'email', question: 'Email?', ref: 'question-1' },
		]);
	});

	it.each([
		[{ confirmation: { enabled: true, emailQuestionPosition: 4, subject: 'S', body: 'B' } }, /questions 1 to 3/],
		[{ confirmation: { enabled: true, emailQuestionPosition: 0, subject: 'S', body: 'B' } }, /questions 1 to 3/],
		[
			{ confirmation: { enabled: true, emailQuestionPosition: 1, subject: 'S', body: 'B' } },
			/text question, not an email question/,
		],
		[{ confirmation: { enabled: true, subject: 'S' } }, /needs "Email Question Position"$/],
	])('refuses %j before the request', async (value, message) => {
		await expect(section('create', 'notifications', value, { questions: QUESTIONS })).rejects.toThrow(message);
	});

	it('creates a confirmation without a subject or message, which sends the standard texts', async () => {
		expect(
			await section('create', 'notifications', { confirmation: { enabled: true, emailQuestionPosition: 2 } }, { questions: QUESTIONS }),
		).toMatchObject({ settings: { notifications: { confirmation: { enabled: true, email_question_id: 'question-2' } } } });
	});

	it('refuses positions when the request carries no question list', async () => {
		await expect(
			section('create', 'notifications', {
				confirmation: { enabled: true, emailQuestionPosition: 1, subject: 'S', body: 'B' },
			}),
		).rejects.toThrow(/no question list/);
	});

	it('refuses a URL parameter name the API would refuse', async () => {
		await expect(
			section('create', 'urlParams', {
				incoming: { parameters: { parameter: [{ name: '1st source' }] } },
			}),
		).rejects.toThrow(/name "1st source"/);
	});

	it('hides a prefilled question only when one is prefilled, and never sends false', async () => {
		const body = await section(
			'create',
			'urlParams',
			{
				incoming: {
					parameters: {
						parameter: [
							{ name: 'email', use: 'prefill', questionPosition: 2, hideWhenPrefilled: true },
							{ name: 'plan', use: 'prefill', questionPosition: 3, hideWhenPrefilled: false },
							{ name: 'utm', use: 'store' },
						],
					},
				},
			},
			{ questions: QUESTIONS.map((question) => ({ ...question })) },
		);
		expect(((body.settings as IDataObject).url_params as IDataObject).incoming).toEqual({
			parameters: [
				{ name: 'email', question_id: 'question-2', hide_when_prefilled: true },
				{ name: 'plan', question_id: 'question-3' },
				{ name: 'utm' },
			],
		});
		await expect(
			section(
				'create',
				'urlParams',
				{ incoming: { parameters: { parameter: [{ name: 'source', use: 'prefill', hideWhenPrefilled: true }] } } },
				{ questions: QUESTIONS },
			),
		).rejects.toThrow(/URL parameter "source" prefills a question, but names none/);
		await expect(
			section('create', 'urlParams', { incoming: { parameters: { parameter: [{ name: 'source', use: 'later' }] } } }),
		).rejects.toThrow(/"Use" has to be "Save Parameter" or "Prefill Question"/);
	});

	it('needs the maximum for a new response limit, and sends nothing for a switch turned off', async () => {
		await expect(
			section('create', 'participation', { responseLimit: { enabled: true, closedText: 'Closed' } }),
		).rejects.toThrow(/Limit Number of Responses needs "Maximum"/);
		expect(
			await section('create', 'participation', {
				responseLimit: { enabled: true, maxResponses: 200, closedText: ' Closed ' },
			}),
		).toEqual({
			settings: { participation: { response_limit: { enabled: true, limit: 200, closed_text: 'Closed' } } },
		});
		expect(
			await section('create', 'participation', { schedule: { enabled: false }, responseLimit: { enabled: false } }),
		).toEqual({});
		expect(await section('create', 'notifications', { confirmation: { enabled: false } })).toEqual({});
	});

	it('builds One Response per Browser as its switch, on Create and Update', async () => {
		for (const variant of ['create', 'update'] as const) {
			for (const enabled of [true, false]) {
				expect(await section(variant, 'participation', { oncePerBrowser: { enabled } })).toEqual({
					settings: { participation: { once_per_browser: { enabled } } },
				});
			}
			await expect(section(variant, 'participation', { oncePerBrowser: { enabled: 'yes' } })).rejects.toThrow(
				/"One Response per Browser" has to be on or off/,
			);
			await expect(section(variant, 'participation', { oncePerBrowser: true })).rejects.toThrow(
				/"Once per Browser" has to be a collection of fields/,
			);
		}
	});
});

describe('Update: only the fields added are sent', () => {
	it('sends the survey mode and a partial quiz section, and null for Remove Passing Threshold', async () => {
		expect(await section('update', 'mode', { surveyMode: '' })).toEqual({});
		expect(await section('update', 'mode', { surveyMode: 'quiz', quiz: { showScore: false } })).toEqual({
			settings: { mode: { survey_mode: 'quiz', quiz: { show_score: false } } },
		});
		expect(
			await section('update', 'mode', {
				quiz: { removePassThreshold: true, passThreshold: 60, reveal: 'per_question' },
			}),
		).toEqual({
			settings: { mode: { quiz: { pass_threshold: null, reveal: 'per_question', show_solutions: true } } },
		});
		expect(await section('update', 'mode', { quiz: { passThreshold: 60 } })).toEqual({
			settings: { mode: { quiz: { pass_threshold: 60 } } },
		});
		await expect(section('update', 'mode', { quiz: { passThreshold: 101 } })).rejects.toThrow(
			/"Passing Threshold \(%\)" has to be a number from 0 to 100/,
		);
	});

	it.each(['create', 'update'] as const)('sends the live presentation switches on %s', async (variant) => {
		expect(
			await section(variant, 'mode', {
				surveyMode: 'live',
				live: {
					presentationBeforeParticipation: true,
					presentationAfterParticipation: false,
					showRoomCode: false,
				},
			}),
		).toEqual({
			settings: {
				mode: {
					survey_mode: 'live',
					live: {
						presentation_before_participation: true,
						presentation_after_participation: false,
						show_room_code: false,
					},
				},
			},
		});
	});

	it.each(['create', 'update'] as const)(
		'sends both time limits in seconds on %s, with null for No Time Limit',
		async (variant) => {
			for (const [choice, minutes, key, label] of [
				['timeLimitSeconds', 'timeLimitMinutes', 'quiz', 'Time Limit'],
				['durationSeconds', 'durationMinutes', 'live', 'Session Time Limit'],
			] as const) {
				const seconds = key === 'quiz' ? 'time_limit_seconds' : 'duration_seconds';
				const sent = async (group: IDataObject) =>
					(
						((await section(variant, 'mode', { surveyMode: key, [key]: group })).settings as IDataObject)
							.mode as IDataObject
					)[key];
				expect(await sent({ [choice]: 'none' })).toEqual({ [seconds]: null });
				expect(await sent({ [choice]: '300' })).toEqual({ [seconds]: 300 });
				expect(await sent({ [choice]: '900', [minutes]: 3 })).toEqual({ [seconds]: 900 });
				expect(await sent({ [choice]: 'custom', [minutes]: 45 })).toEqual({ [seconds]: 2700 });
				expect(await sent({ [minutes]: '20' })).toEqual({ [seconds]: 1200 });
				await expect(sent({ [choice]: 'custom' })).rejects.toThrow(`${label} (Minutes)`);
				await expect(sent({ [choice]: 'custom', [minutes]: 1441 })).rejects.toThrow(/whole number from 1 to 1440/);
				await expect(sent({ [choice]: 'custom', [minutes]: 2.5 })).rejects.toThrow(/whole number from 1 to 1440/);
				await expect(sent({ [choice]: '120' })).rejects.toThrow(`"${label}" has to be`);
			}
		},
	);

	it('sends recipients, "me" included, and keeps other settings already on the body', async () => {
		expect(
			await section(
				'update',
				'notifications',
				{ newResponse: { recipientUserIds: ['me', '5d1c2b3a-1111-4222-8333-444455556666'], frequency: 'daily' } },
				{ settings: { show_progress: false } },
			),
		).toEqual({
			settings: {
				show_progress: false,
				notifications: {
					new_response: {
						frequency: 'daily',
						recipient_user_ids: ['me', '5d1c2b3a-1111-4222-8333-444455556666'],
					},
				},
			},
		});
	});

	it('sends the team notification and the participant confirmation from one card', async () => {
		expect(
			await section('update', 'notifications', {
				newResponse: { enabled: true, frequency: 'immediate', recipientUserIds: [] },
				confirmation: { enabled: false },
			}),
		).toEqual({
			settings: {
				notifications: {
					new_response: { enabled: true, frequency: 'immediate', recipient_user_ids: [] },
					confirmation: { enabled: false },
				},
			},
		});
		expect(await section('update', 'notifications', { newResponse: { enabled: false } })).toEqual({
			settings: { notifications: { new_response: { enabled: false } } },
		});
	});

	it('turns the run window and the response limit off on Update', async () => {
		expect(
			await section('update', 'participation', { schedule: { enabled: false }, responseLimit: { enabled: false } }),
		).toEqual({
			settings: {
				participation: { schedule: { start_at: null, end_at: null }, response_limit: { enabled: false } },
			},
		});
		expect(
			await section('update', 'participation', { schedule: { startAt: 'null', endAt: '2026-12-31T00:00:00Z' } }),
		).toEqual({
			settings: { participation: { schedule: { start_at: null, end_at: '2026-12-31T00:00:00Z' } } },
		});
	});

	it('sends empty texts for Use the Standard Text on Update, over the own texts', async () => {
		expect(
			await section('update', 'notifications', {
				confirmation: { enabled: true, subject: 'Hi', body: 'Thanks', useStandardText: true },
			}),
		).toEqual({ settings: { notifications: { confirmation: { enabled: true, subject: '', body: '' } } } });
		expect(
			await section('update', 'notifications', { confirmation: { subject: '', useStandardText: false } }),
		).toEqual({});
		expect(
			await section('update', 'notifications', { confirmation: { enabled: false, useStandardText: true } }),
		).toEqual({ settings: { notifications: { confirmation: { enabled: false } } } });
		// n8n drops the own texts while Use the Standard Text is on.
		expect(
			kept('update', 'notifications', { confirmation: { subject: 'Hi', body: 'Thanks', useStandardText: true } }),
		).toEqual({ confirmation: { useStandardText: true } });
	});

	it('takes question IDs from the dropdowns', async () => {
		expect(
			await section('update', 'notifications', { confirmation: { emailQuestionId: 'q_mail', subject: 'Hi' } }),
		).toEqual({ settings: { notifications: { confirmation: { email_question_id: 'q_mail', subject: 'Hi' } } } });
		expect(
			await section('update', 'urlParams', {
				incoming: {
					parameters: {
						parameter: [{ name: 'source', use: 'prefill', questionId: 'q_src' }, { name: 'utm' }],
					},
				},
				outgoing: {
					action: 'own_button',
					parameters: {
						parameter: [{ name: 'q1_correct', source: 'quiz_correct', question: 'q_src' }],
					},
				},
			}),
		).toEqual({
			settings: {
				url_params: {
					incoming: { parameters: [{ name: 'source', question_id: 'q_src' }, { name: 'utm' }] },
					outgoing: {
						action: 'own_button',
						parameters: [{ name: 'q1_correct', source: 'quiz_correct', source_id: 'q_src' }],
					},
				},
			},
		});
		await expect(section('update', 'urlParams', { outgoing: { action: 'later' } })).rejects.toThrow(
			/"Target Address After Submitting" has to be "Off", "Automatic Redirect" or "Your Own Button"/,
		);
		await expect(section('update', 'urlParams', { outgoing: { delaySeconds: 31 } })).rejects.toThrow(
			/"Redirect After \(Seconds\)" has to be a whole number from 0 to 30/,
		);
	});

	it('hides a prefilled draft question only when one is chosen', async () => {
		expect(
			await section('update', 'urlParams', {
				incoming: {
					parameters: {
						parameter: [
							{ name: 'source', use: 'prefill', questionId: 'q_src', hideWhenPrefilled: true },
							{ name: 'utm', use: 'prefill', questionId: 'q_utm', hideWhenPrefilled: false },
						],
					},
				},
			}),
		).toEqual({
			settings: {
				url_params: {
					incoming: {
						parameters: [
							{ name: 'source', question_id: 'q_src', hide_when_prefilled: true },
							{ name: 'utm', question_id: 'q_utm' },
						],
					},
				},
			},
		});
		await expect(
			section('update', 'urlParams', {
				incoming: {
					parameters: { parameter: [{ name: 'utm', use: 'prefill', questionId: ' ', hideWhenPrefilled: true }] },
				},
			}),
		).rejects.toThrow(/URL parameter "utm" prefills a question, but names none/);
		await expect(
			section('update', 'urlParams', {
				incoming: {
					parameters: {
						parameter: [{ name: 'utm', use: 'prefill', questionId: 'q_utm', hideWhenPrefilled: 'yes' }],
					},
				},
			}),
		).rejects.toThrow(/"Hide Question" has to be on or off, not "yes"/);
	});

	it('clears an outgoing list without a target, and leaves out what Off hides', async () => {
		expect(await section('update', 'urlParams', { outgoing: { parameters: { parameter: [] } } })).toEqual({
			settings: { url_params: { outgoing: { parameters: [] } } },
		});
		expect(
			await section('update', 'urlParams', {
				outgoing: { action: 'none', url: 'https://example.com', parameters: { parameter: [] } },
			}),
		).toEqual({ settings: { url_params: { outgoing: { action: 'none' } } } });
	});

	it('sends nothing for a card that was added empty', async () => {
		for (const name of ['mode', 'participation', 'language', 'notifications', 'urlParams'])
			expect(await section('update', name, {})).toEqual({});
		// An object inside a card added empty says nothing either.
		expect(await section('update', 'mode', { quiz: {}, live: {} })).toEqual({});
		expect(
			await section('update', 'participation', { schedule: {}, responseLimit: {}, oncePerBrowser: {} }),
		).toEqual({});
		expect(await section('update', 'notifications', { newResponse: {}, confirmation: {} })).toEqual({});
		expect(await section('update', 'urlParams', { incoming: {}, outgoing: {} })).toEqual({});
	});
});

describe('survey mode', () => {
	it('offers Survey Mode on Create only in Settings → Mode', () => {
		expect(
			visibleFields(properties, { resource: 'survey', operation: 'create' }).find(
				(field) => field.name === 'surveyMode',
			),
		).toBeUndefined();
		const create = cardFields('create', 'mode').find((field) => field.name === 'surveyMode')!;
		const update = cardFields('update', 'mode').find((field) => field.name === 'surveyMode')!;
		expect((create.options as Array<{ value: string }>).map((option) => option.value)).toEqual(['survey', 'quiz', 'live']);
		expect((update.options as Array<{ value: string }>).map((option) => option.value)).toEqual(['', 'survey', 'quiz', 'live']);
	});
});

describe('Survey → Create questions', () => {
	it('offers Builder and JSON, and refuses any other saved choice before sending', async () => {
		const field = visibleFields(properties, {
			resource: 'survey',
			operation: 'create',
			mode: 'manual',
		}).find((candidate) => candidate.name === 'questionInput');
		expect(field?.options?.map((option) => ('value' in option ? option.value : undefined))).toEqual(
			['builder', 'json'],
		);
		const { context } = createMockContext({
			parameters: { mode: 'manual', questionInput: 'template' },
		});
		await expect(buildQuestionsIntoBody.call(context, { url: '' })).rejects.toThrow(
			/"Questions" has to be "builder" or "json"/,
		);
	});
});

describe('Survey → Get Many filters', () => {
	it('filters by survey mode and by folder, with Unfiled as a choice', () => {
		const options = collectionOptions({ resource: 'survey', operation: 'getAll' }, 'options');
		expect(options.find((field) => field.name === 'surveyMode')?.routing?.send).toMatchObject({
			type: 'query',
			property: 'survey_mode',
		});
		const folder = options.find((field) => field.name === 'folderId');
		expect(folder?.typeOptions?.loadOptionsMethod).toBe('getFolderFilters');
		expect(folder?.routing?.send).toMatchObject({ type: 'query', property: 'folder_id' });
	});
});

it.each(['create', 'update'] as const)('maps Never feedback to the API pair on %s', async (variant) => {
	expect(await section(variant, 'mode', { surveyMode: 'quiz', quiz: { reveal: 'none', showScore: true } })).toEqual({
		settings: { mode: { survey_mode: 'quiz', quiz: { reveal: 'end', show_solutions: false, show_score: true } } },
	});
});

it.each(['end', 'per_question'])('reenables solutions with %s after Never', async (reveal) => {
	expect(await section('update', 'mode', { quiz: { reveal } })).toEqual({
		settings: { mode: { quiz: { reveal, show_solutions: true } } },
	});
});
