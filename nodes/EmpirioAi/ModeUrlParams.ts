import type { INodeProperties } from 'n8n-workflow';

import { OUTGOING_ACTIONS, type ModeSettingsVariant as Variant } from './ModeSettingsBody';
import { card, group, POSITION_HINT, questionReference } from './ModeSettingsFields';
import { when } from './SurveyTabs';

/** URL Parameters: the Incoming tab's captured parameters, then the Outgoing tab. */
export function urlParamsCard(variant: Variant): INodeProperties {
	const target = when(variant, 'action', ['redirect', 'own_button'], OUTGOING_ACTIONS);
	const incoming: INodeProperties[] = [
		{
			displayName: 'Incoming Parameters',
			name: 'parameters',
			type: 'fixedCollection',
			typeOptions: { multipleValues: true },
			placeholder: 'Add Parameter',
			default: {},
			description:
				'Incoming tab: values from the participation link, such as ?source=newsletter, stored with each response. Up to 20; the parameters listed here are captured, none listed captures none. Replaces the stored list.',
			options: [
				{
					name: 'parameter',
					displayName: 'Parameter',
					values: [
						{
							displayName: 'Parameter Name',
							name: 'name',
							type: 'string',
							default: '',
							required: true,
							placeholder: 'e.g. source',
							description: 'The parameter name as it appears in the link',
						},
						{
							displayName: 'Use',
							name: 'use',
							type: 'options',
							default: 'store',
							options: [
								{
									name: 'Save Parameter',
									value: 'store',
									description: 'Store the value with each response',
								},
								{
									name: 'Prefill Question',
									value: 'prefill',
									description: 'Also fill a question with the value',
								},
							],
							description: 'What the value is used for',
						},
						variant === 'create'
							? {
									displayName: 'Question Position',
									name: 'questionPosition',
									type: 'number',
									default: 1,
									typeOptions: { minValue: 1, numberPrecision: 0 },
									displayOptions: { show: { use: ['prefill'] } },
									description: `The question that starts out filled with the value. Text, long text, email, phone, number, yes/no, single-choice, image-single-choice and dropdown questions take a value from the link. Participants can still change it unless Hide Question is on. ${POSITION_HINT}.`,
								}
							: {
									displayName: 'Question Name or ID',
									name: 'questionId',
									type: 'options',
									typeOptions: {
										loadOptionsDependsOn: ['surveyId.value'],
										loadOptionsMethod: 'getDraftQuestions',
									},
									default: '',
									required: true,
									displayOptions: { show: { use: ['prefill'] } },
									description:
										'The question that starts out filled with the value. Text, long text, email, phone, number, yes/no, single-choice, image-single-choice and dropdown questions take a value from the link. Participants can still change it unless Hide Question is on. Choose from the list, or specify an ID using an <a href="https://docs.n8n.io/code/expressions/">expression</a>.',
								},
						{
							displayName: 'Hide Question',
							name: 'hideWhenPrefilled',
							type: 'boolean',
							default: false,
							displayOptions: { show: { use: ['prefill'] } },
							description:
								"Whether participants skip the question when the link supplies a valid value for it. The question is then answered with that value; otherwise it shows as usual.",
						},
					],
				},
			],
		},
	];
	const outgoing: INodeProperties[] = [
		{
			// `action`, the API's name: n8n's linter reads a parameter of that name as an
			// action list and asks each option for an `action` label, which they carry.
			displayName: 'Target Address After Submitting',
			name: 'action',
			type: 'options',
			default: 'none',
			options: [
				{
					name: 'Off',
					value: 'none',
					action: 'Turn the target address off',
					description: 'No redirect and no button of your own; the end page keeps the empirio.ai button',
				},
				{
					name: 'Automatic Redirect',
					value: 'redirect',
					action: 'Redirect participants',
					description:
						'Right away without an end page, otherwise after its countdown. Not for live polls.',
				},
				{
					name: 'Your Own Button',
					value: 'own_button',
					action: 'Show your own button',
					description: 'A button on the end page that opens the target address. Needs the end page.',
				},
			],
			description:
				'Where participants go after submitting. The same setting as End Page → Button and Redirect.',
		},
		{
			displayName: 'Target Address',
			name: 'url',
			type: 'string',
			default: '',
			placeholder: 'https://example.com/thanks',
			displayOptions: target,
			description:
				"Where participants are sent. It is the same address as the End Page's Target Address: fill in only one of the two, or the same value in both.",
		},
		{
			displayName: 'Redirect After (Seconds)',
			name: 'delaySeconds',
			type: 'number',
			default: 3,
			typeOptions: { minValue: 0, maxValue: 30, numberPrecision: 0 },
			displayOptions: when(variant, 'action', ['redirect'], OUTGOING_ACTIONS),
			description:
				"For the automatic redirect: how long the end page counts down first; without an end page participants go on straight away. Surveys and quizzes only. The same value as the End Page's Redirect After.",
		},
		{
			displayName: 'Outgoing Parameters',
			name: 'parameters',
			type: 'fixedCollection',
			typeOptions: { multipleValues: true },
			placeholder: 'Add Parameter',
			default: {},
			displayOptions: target,
			description:
				'Values appended to the target address while participants are sent on, up to 20. Replaces the stored list.',
			options: [
				{
					name: 'parameter',
					displayName: 'Parameter',
					values: [
						{
							displayName: 'Parameter Name',
							name: 'name',
							type: 'string',
							default: '',
							required: true,
							placeholder: 'e.g. ref',
							description:
								'The parameter name in the target address. For quiz values the editor suggests passed, score, percentage and q1_correct.',
						},
						{
							displayName: 'Source',
							name: 'source',
							type: 'options',
							default: 'url_param',
							options: [
								{
									name: 'URL Parameter',
									value: 'url_param',
									description: 'A parameter captured from the participation link',
								},
								{
									name: 'Answer',
									value: 'answer',
									description: "A participant's answer to a question",
								},
								{
									name: 'Quiz Result',
									value: 'quiz_result',
									description: 'Quizzes only: passed (1 or 0), the points or the percentage',
								},
								{
									name: 'Quiz Question Answered Correctly',
									value: 'quiz_correct',
									description: 'Quizzes only: 1 when a scored question was answered correctly, otherwise 0',
								},
							],
							description:
								'Where the value comes from. Participants can see and change values in an address; a webhook is the reliable channel.',
						},
						{
							displayName: 'URL Parameter Name',
							name: 'urlParameter',
							type: 'string',
							default: '',
							required: true,
							placeholder: 'e.g. source',
							displayOptions: { show: { source: ['url_param'] } },
							description: 'The captured URL parameter whose value is passed on',
						},
						questionReference(
							variant,
							'questionPosition',
							'question',
							'Question',
							'The question whose answer, or whether it was answered correctly, is passed on',
							'getDraftQuestions',
							{ displayOptions: { show: { source: ['answer', 'quiz_correct'] } }, required: true },
						),
						{
							displayName: 'Quiz Value',
							name: 'quizValue',
							type: 'options',
							default: 'passed',
							options: [
								{ name: 'Passed (1 or 0)', value: 'passed' },
								{ name: 'Points', value: 'score' },
								{ name: 'Percentage', value: 'percentage' },
							],
							displayOptions: { show: { source: ['quiz_result'] } },
							description: 'Which part of the quiz result is passed on',
						},
					],
				},
			],
		},
	];
	return card(
		variant,
		'urlParams',
		'URL Parameters',
		'Incoming: values captured from the participation link. Outgoing: where participants go after submitting, and the values appended to that address. Only added fields are sent.',
		[
			group(
				'incoming',
				'Incoming',
				'Incoming tab: the parameters captured from the participation link. Only added fields are sent.',
				incoming,
			),
			group(
				'outgoing',
				'Outgoing',
				'Outgoing tab: where participants go after submitting, and the values appended to that address. Only added fields are sent.',
				outgoing,
			),
		],
	);
}

