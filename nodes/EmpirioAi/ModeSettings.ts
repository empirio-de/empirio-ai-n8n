// The Settings tab of Survey → Create (Additional Fields) and Update (Update Fields) as the
// web UI's cards, in its order: Mode (with the quiz and live options), General,
// Participation, Language, Notifications (team notifications and the participant
// confirmation) and URL Parameters (Incoming, Outgoing). Every card and every object inside
// it carries the API's name in camelCase (`settings.participation.response_limit.limit` is
// Participation → Response Limit → Limit). The A/B test card stays out by owner decision.
// The bodies are built in ModeSettingsBody.ts.
import type { INodeProperties, INodePropertyOptions } from 'n8n-workflow';

import { masterLocaleOptions, supportedLocaleOptions } from './LocaleOptions';
import {
	MODES,
	ON_OFF,
	type ModeSettingsVariant,
} from './ModeSettingsBody';
import { tabSection, tabsParent, when } from './SurveyTabs';
import { card, group, questionReference } from './ModeSettingsFields';
import { urlParamsCard } from './ModeUrlParams';

// The body builders live in ModeSettingsBody.ts. Re-exported here, so this file
// stays the one entry point of the Settings tab.
export { setSettingsCardIntoBody } from './ModeSettingsBody';

/**
 * Create and Update take the same cards, and differ in three ways.
 *
 * - **Question references.** On Update the questions exist, so a dropdown of
 *   the draft's questions names them. On Create they do not exist yet: the
 *   author gives the question's position in the question list, and the node
 *   gives that question a `ref`, which the API accepts in the same request.
 * - **Removals.** Update can clear a stored value: "Remove Passing Threshold"
 *   sends `null`, and Team Recipients lists the survey's collaborators. On
 *   Create there is nothing stored to clear and nobody to list but the owner,
 *   who receives notifications anyway.
 * - **Dependencies** (see `when`). On Create a dependent field shows once its
 *   parent is set to the value the web UI shows it for. On Update an unset
 *   parent keeps a stored value the node cannot see, so the field hides only
 *   when the parent is set to another value. n8n shows every dependent field
 *   while its parent is an expression, so the body builders read a dependent
 *   field only while the parent's evaluated value shows it (`shownFor`).
 *
 * Every card is a collection, so only the fields the author adds are sent. The
 * API merges a section into what is stored, field by field, so on Update a
 * field left out keeps its value. Lists (incoming and outgoing URL parameters,
 * recipients) are replaced as a whole.
 */
type Variant = ModeSettingsVariant;

/** The web UI's time limit choice: no limit, 5, 10 or 15 minutes, or custom minutes. */
function durationOptions(noLimit: string): INodePropertyOptions[] {
	return [
		{ name: 'No Time Limit', value: 'none', description: noLimit },
		...[5, 10, 15].map((minutes) => ({ name: `${minutes} Minutes`, value: String(minutes * 60) })),
		{ name: 'Custom', value: 'custom', description: 'The minutes set in the field below' },
	];
}

/** The custom minutes of a time limit choice, which the API takes in seconds. */
function minutesField(name: string, displayName: string, choice: string): INodeProperties {
	return {
		displayName,
		name,
		type: 'number',
		default: 10,
		typeOptions: { minValue: 1, maxValue: 1440, numberPrecision: 0 },
		displayOptions: { show: { [choice]: ['custom'] } },
		description: 'Time limit in whole minutes, 1 to 1440. Sent in seconds.',
	};
}

/** Mode: the survey mode, then the quiz options for a quiz and the live options for a live poll. */
function modeCard(variant: Variant): INodeProperties {
	const update = variant === 'update';
	const modeDefault = update ? '' : 'survey';
	// On Create the pass texts need the threshold beside them. n8n has no display rule for
	// "a field is added" that every version reads, so the builder refuses texts without it.
	const passTexts = update ? { hide: { removePassThreshold: [true] } } : undefined;
	const quiz: INodeProperties[] = [
		{
			displayName: 'Time Limit',
			name: 'timeLimitSeconds',
			type: 'options',
			default: '600',
			options: durationOptions('Participants take as long as they need'),
			description:
				'Time each participant has, counted from Start on the welcome page, or from opening the link without one. When it runs out, the given answers are graded.',
		},
		minutesField('timeLimitMinutes', 'Time Limit (Minutes)', 'timeLimitSeconds'),
		{
			displayName: 'Show Feedback',
			name: 'reveal',
			type: 'options',
			default: 'per_question',
			options: [
				{
					name: 'After Each Question',
					value: 'per_question',
					description: 'Right after each answer, which then cannot be changed',
				},
				{ name: 'At the End', value: 'end', description: 'On the final page' },
				{ name: 'Never', value: 'none', description: 'No solutions; the score is set separately' },
			],
			description: 'When participants see which answers are correct',
		},
		{
			displayName: 'Show Score',
			name: 'showScore',
			type: 'boolean',
			default: true,
			description: 'Whether participants see their points and percentage at the end',
		},
		{
			displayName: 'Passing Threshold (%)',
			name: 'passThreshold',
			type: 'number',
			default: 50,
			typeOptions: { minValue: 0, maxValue: 100 },
			...(passTexts ? { displayOptions: passTexts } : {}),
			description: 'Share of the maximum points needed to pass, 0 to 100',
		},
		...(update
			? [
					{
						displayName: 'Remove Passing Threshold',
						name: 'removePassThreshold',
						type: 'boolean' as const,
						default: true,
						description: 'Whether to remove the passing threshold, so the quiz has no passed or failed result',
					},
				]
			: []),
		{
			displayName: 'Text When Passed',
			name: 'passedText',
			type: 'string',
			typeOptions: { rows: 2 },
			default: '',
			...(passTexts ? { displayOptions: passTexts } : {}),
			description: update
				? 'With a passing threshold only. Message for participants who reach it.'
				: 'Together with Passing Threshold (%). Message for participants who reach it.',
		},
		{
			displayName: 'Text When Not Passed',
			name: 'failedText',
			type: 'string',
			typeOptions: { rows: 2 },
			default: '',
			...(passTexts ? { displayOptions: passTexts } : {}),
			description: update
				? 'With a passing threshold only. Message for participants who stay below it.'
				: 'Together with Passing Threshold (%). Message for participants who stay below it.',
		},
	];
	const live: INodeProperties[] = [
		{
			displayName: 'Session Time Limit',
			name: 'durationSeconds',
			type: 'options',
			default: '600',
			options: durationOptions('Sessions stay open until you end them or the scheduled participation end'),
			description: 'How long new sessions run',
		},
		minutesField('durationMinutes', 'Session Time Limit (Minutes)', 'durationSeconds'),
		{
			displayName: 'Show Room Code in the Presentation',
			name: 'showRoomCode',
			type: 'boolean',
			default: true,
			description:
				'Whether the presentation shows the QR code and room code on every slide. Turn it off for livestreams.',
		},
		{
			displayName: 'Show Presentation Before Participation',
			name: 'presentationBeforeParticipation',
			type: 'boolean',
			default: false,
			description:
				'Whether visitors first see the presentation and can start or resume participating from there',
		},
		{
			displayName: 'Show Presentation After Participation',
			name: 'presentationAfterParticipation',
			type: 'boolean',
			default: false,
			description:
				'Whether participants can open the current results from the end page right after submitting',
		},
	];
	return card(
		variant,
		'mode',
		'Mode',
		'Survey, quiz or live poll, with the options of that mode. Only added fields are sent.',
		[
			{
				displayName: 'Survey Mode',
				name: 'surveyMode',
				type: 'options',
				default: modeDefault,
				options: [
					...(update
						? [{ name: 'Keep Current', value: '', description: 'Leave the stored mode as it is' }]
						: []),
					{ name: 'Survey', value: 'survey' },
					{ name: 'Quiz', value: 'quiz' },
					{ name: 'Live Poll', value: 'live' },
				],
				description: update
					? 'How the survey runs. The quiz options show for Keep Current and Quiz, the live options for Keep Current and Live Poll.'
					: 'How the survey runs. Leave it out for a survey, or for the mode an AI generation chooses. The quiz options show for Quiz, the live options for Live Poll.',
			},
			group(
				'quiz',
				'Quiz',
				'Quizzes only: time limit, feedback, score and passing threshold. Only added fields are sent.',
				quiz,
				when(variant, 'surveyMode', ['quiz'], MODES),
			),
			group(
				'live',
				'Live Poll',
				'Live polls only: session time limit and presentation. Only added fields are sent.',
				live,
				when(variant, 'surveyMode', ['live'], MODES),
			),
		],
	);
}

/** General: title and auto-advance, sent as plain settings. */
function generalCard(variant: Variant): INodeProperties {
	return tabSection(
		`${tabsParent(variant)}.settings.general`,
		'General',
		[
			{
				// Not `required`: n8n checks a collection descendant against the root path,
				// which would block valid Create and Update nodes before any preSend runs.
				// `requireTitleInManualMode` checks it on Create.
				displayName: 'Title',
				name: 'title',
				type: 'string',
				default: '',
				description:
					variant === 'create'
						? 'Survey title. Required for manual questions; optional for AI.'
						: 'Survey title',
				routing: { send: { type: 'body', property: 'settings.general.title' } },
			},
			{
				displayName: 'Auto-Advance to Next Question',
				name: 'autoAdvance',
				type: 'boolean',
				default: true,
				routing: { send: { type: 'body', property: 'settings.general.auto_advance' } },
				description:
					'Whether supported question types move the respondent on automatically after an answer. Turn off to make respondents press continue.',
			},
		],
		'Title and auto-advance. Only added fields are sent.',
	);
}

/**
 * Participation: the run window (`schedule`, applies immediately, also in AI
 * mode), the response limit and one response per browser (both take effect on
 * publishing). `scheduleOnly` is AI mode's card, where only the run window
 * applies.
 */
export function participationCard(variant: Variant, scheduleOnly = false): INodeProperties {
	const on = when(variant, 'enabled', [true], ON_OFF);
	const fields: INodeProperties[] = [
		group('schedule', 'Schedule', 'The run window. Only added fields are sent.', [
			{
				displayName: 'Set Duration',
				name: 'enabled',
				type: 'boolean',
				default: true,
				description:
					variant === 'create'
						? 'Whether the survey activates and deactivates itself at set times, without anybody publishing again. Applies immediately.'
						: 'Whether the survey activates and deactivates itself at set times, without anybody publishing again. Off removes both times. Applies immediately.',
			},
			{
				displayName: 'Start Date & Time',
				name: 'startAt',
				type: 'dateTime',
				default: '',
				displayOptions: on,
				description:
					'When the survey activates itself. Leave empty to open it as soon as it is published. Send the literal `null` to remove a start that is already set.',
			},
			{
				displayName: 'End Date & Time',
				name: 'endAt',
				type: 'dateTime',
				default: '',
				displayOptions: on,
				description:
					'When the survey deactivates itself. Must be later than the start. Leave empty to keep it open. Send the literal `null` to remove an end that is already set.',
			},
		]),
	];
	if (!scheduleOnly) {
		fields.push(
			group('responseLimit', 'Response Limit', 'Closing after a number of completed responses. Only added fields are sent.', [
				{
					displayName: 'Limit Number of Responses',
					name: 'enabled',
					type: 'boolean',
					default: true,
					description:
						'Whether the survey deactivates itself once a number of completed responses is reached. Takes effect on publishing.',
				},
				{
					// The API's `limit`. n8n's linter takes a number named `limit` for the
					// pagination limit and holds it to a default of 50 and the description
					// "Max number of results to return", so this one keeps its own name.
					displayName: 'Maximum',
					name: 'maxResponses',
					type: 'number',
					default: 100,
					typeOptions: { minValue: 1, numberPrecision: 0 },
					displayOptions: on,
					description: 'Completed responses after which the survey closes',
				},
				{
					displayName: 'Text When Full',
					name: 'closedText',
					type: 'string',
					typeOptions: { rows: 2 },
					default: '',
					displayOptions: on,
					description: 'Message for visitors once the limit is reached. Leave it out for a default text.',
				},
			]),
			group('oncePerBrowser', 'Once per Browser', 'One response per browser. Only added fields are sent.', [
				{
					displayName: 'One Response per Browser',
					name: 'enabled',
					type: 'boolean',
					default: true,
					description:
						"Whether each browser can take part only once. Surveys and quizzes only; a live poll ignores it. On the survey's own page, participants first consent in the cookie banner and cannot take part without it. After a participant with consent submits, that browser cannot take part again for 90 days. Embedded surveys and the preview link show no banner and never remember a browser. Takes effect on publishing.",
				},
			]),
		);
	}
	return card(
		variant,
		'participation',
		'Participation',
		scheduleOnly
			? 'The run window, which applies immediately. Only added fields are sent.'
			: 'Run window, response limit and one response per browser. Only added fields are sent.',
		fields,
	);
}

/** Language: the participation language and the additional languages of a multi-language survey. */
function languageCard(variant: Variant): INodeProperties {
	const create = variant === 'create';
	const localeDefault = create ? '' : 'en-US';
	return card(variant, 'language', 'Language', 'Participation language and multi-language. Only added fields are sent.', [
		{
			displayName: 'Participation Language',
			name: 'masterLocale',
			type: 'options',
			options: create ? masterLocaleOptions : [...supportedLocaleOptions],
			default: localeDefault,
			description: create
				? "The language the survey is written and answered in, in BCP 47 form. Leave empty to detect the content language for AI creation, or use the account language for manual creation. Unsupported content languages keep their wording with English system texts."
				: 'The language the survey is written and answered in',
		},
		{
			displayName: 'Multi-Language',
			name: 'multiLanguageEnabled',
			type: 'boolean',
			default: true,
			description: 'Whether respondents can pick the language they answer in',
		},
		{
			displayName: 'Additional Languages',
			name: 'additionalLocales',
			type: 'multiOptions',
			options: [...supportedLocaleOptions],
			default: [],
			displayOptions: when(variant, 'multiLanguageEnabled', [true], ON_OFF),
			description:
				'Languages offered alongside the participation language. A language has to be listed here before Translations can write it. Replaces the stored list.',
		},
	]);
}

/** Notifications: the team's notification of new responses and the participant's confirmation email. */
function notificationsCard(variant: Variant): INodeProperties {
	const on = when(variant, 'enabled', [true], ON_OFF);
	const create = variant === 'create';
	// On Update, Use the Standard Text wins over the own texts and hides them.
	const ownText = create ? on : { hide: { ...on.hide, useStandardText: [true] } };
	const placeholders =
		'{{surveyTitle}} is replaced with the survey title, {{date}} and {{time}} with when the response was received';
	return card(
		variant,
		'notifications',
		'Notifications',
		create
			? 'Emails about new responses, to the survey owner, and the confirmation email to participants. Only added fields are sent.'
			: 'Emails about new responses to the team, and the confirmation email to participants. Only added fields are sent.',
		[
			group('newResponse', 'New Response', 'The email about new responses. Only added fields are sent.', [
				{
					displayName: 'New Response',
					name: 'enabled',
					type: 'boolean',
					default: true,
					description: create
						? 'Whether the survey owner gets an email about new responses'
						: 'Whether the team gets an email about new responses',
				},
				{
					displayName: 'Frequency',
					name: 'frequency',
					type: 'options',
					default: 'immediate',
					options: [
						{ name: 'Immediately', value: 'immediate', description: 'One email per response' },
						{ name: 'Daily Summary', value: 'daily', description: 'One summary email per day' },
					],
					displayOptions: on,
					description: 'How often notifications are sent',
				},
				...(create
					? []
					: [
							{
								displayName: 'Team Recipient Names or IDs',
								name: 'recipientUserIds',
								type: 'multiOptions' as const,
								typeOptions: {
									loadOptionsDependsOn: ['surveyId.value'],
									loadOptionsMethod: 'getCollaborators',
								},
								default: [],
								displayOptions: on,
								description:
									'Who receives the notifications: you, the owner or collaborators of the survey. Replaces the stored list. Leave it empty to notify the owner. Choose from the list, or specify IDs using an <a href="https://docs.n8n.io/code/expressions/">expression</a>.',
							},
						]),
			]),
			group('confirmation', 'Confirmation to Participants', 'The confirmation email to participants. Only added fields are sent.', [
				{
					displayName: 'Confirmation to Participants',
					name: 'enabled',
					type: 'boolean',
					default: true,
					description: create
						? 'Whether each participant gets an email after submitting, to the address they entered in an email question. Needs the email question.'
						: 'Whether each participant gets an email after submitting, to the address they entered in an email question',
				},
				questionReference(
					variant,
					'emailQuestionPosition',
					'emailQuestionId',
					'Email Question',
					'The email question whose answer receives the confirmation',
					'getEmailQuestions',
					{ displayOptions: on },
				),
				{
					displayName: 'Subject',
					name: 'subject',
					type: 'string',
					default: '',
					displayOptions: ownText,
					description: create
						? `Subject line of the confirmation email. Leave it out for our standard subject in the participant's language. ${placeholders}.`
						: `Subject line of the confirmation email. ${placeholders}.`,
				},
				{
					displayName: 'Message',
					name: 'body',
					type: 'string',
					typeOptions: { rows: 4 },
					default: '',
					displayOptions: ownText,
					description: `Text of the confirmation email.${create ? " Leave it out for our standard text in the participant's language." : ''} ${placeholders}, {{answer:&lt;question ID&gt;}} with an earlier answer. In a quiz, the participant's result follows it as the end page shows it.`,
				},
				...(create
					? []
					: [
							{
								displayName: 'Use the Standard Text',
								name: 'useStandardText',
								type: 'boolean' as const,
								default: true,
								displayOptions: on,
								description:
									"Whether to send the standard subject and text in the participant's language again. Own texts are removed.",
							},
						]),
			]),
		],
	);
}

/** The Settings tab's cards of one variant, in the web UI's order. */
export function settingsCards(variant: Variant): INodeProperties[] {
	return [
		modeCard(variant),
		generalCard(variant),
		participationCard(variant),
		languageCard(variant),
		notificationsCard(variant),
		urlParamsCard(variant),
	];
}
