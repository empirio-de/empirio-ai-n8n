import type { INodeProperties } from 'n8n-workflow';

import { buildQuestionsIntoBody, parseJsonIntoBody } from './GenericFunctions';
import { settingsCards } from './ModeSettings';
import { questionEntryFields } from './QuestionBuilder';
import { endPageSection, welcomePageSection } from './SurveyPages';
import { appearanceTab, tabSection } from './SurveyTabs';

const PARENT = 'additionalFields';

/** The new survey's access mode, the one share setting a survey that does not exist yet takes. */
const share: INodeProperties[] = [
	{
		displayName: 'Access Control',
		name: 'accessMode',
		type: 'options',
		default: 'open',
		options: [
			{
				name: 'Open',
				value: 'open',
				description: 'Anyone with the participation link takes part',
			},
			{
				name: 'With Code',
				value: 'code',
				description:
					"Anyone with the participation link and the survey's six-digit access code takes part. Publishing creates the code; Survey → Get returns it in share.links.participant.access_code.",
			},
			{
				name: 'Invite-Only',
				value: 'invite_only',
				description:
					'Only invited people take part, each with the personal code of an invitation (Invitation → Create)',
			},
		],
		description:
			'Share → Access: who may take part. Takes effect with the first publish. In AI mode it replaces the access the generation chose. Surveys and quizzes only: a live poll is open.',
		routing: { send: { type: 'body', property: 'share.access_mode' } },
	},
];

export const surveyCreateFields: INodeProperties[] = [
	{
		displayName: 'Questions',
		name: 'questionInput',
		type: 'options',
		options: [
			{
				name: 'Builder',
				value: 'builder',
				description: 'Assemble the questions from typed fields',
			},
			{
				name: 'JSON',
				value: 'json',
				description: 'Send a raw question array, for generated or copied content',
			},
		],
		default: 'builder',
		displayOptions: {
			show: { resource: ['survey'], operation: ['create'], mode: ['manual'] },
		},
		// Both inputs are read by this one preSend, so exactly one of them ends up
		// on the body no matter which field n8n considers visible.
		routing: { send: { preSend: [buildQuestionsIntoBody] } },
		description: 'How the questions are entered',
	},
	{
		displayName: 'Question List',
		name: 'questionsBuilder',
		type: 'fixedCollection',
		required: true,
		typeOptions: { multipleValues: true, sortable: true, minRequiredFields: 1 },
		placeholder: 'Add Question',
		default: {},
		displayOptions: {
			show: {
				resource: ['survey'],
				operation: ['create'],
				mode: ['manual'],
				questionInput: ['builder'],
			},
		},
		description: 'The questions of the survey, in the order respondents see them',
		options: [
			{
				name: 'question',
				displayName: 'Question',
				values: questionEntryFields,
			},
		],
	},
	{
		displayName: 'Questions (JSON)',
		name: 'questions',
		type: 'json',
		required: true,
		// Blank, not `[]`. This was the one control in the node pre-filled with a
		// value the node itself refuses — `questionsFromJson` answers *"A survey
		// needs at least one question"* to an empty list and to a blank alike, so
		// the old default put a rejection in the field before the author had
		// typed anything. Blank matches the nine other `type: 'json'` fields in
		// this file and leaves the shape to the placeholder, which cannot be
		// mistaken for a value that would send.
		default: '',
		placeholder: '[{ "type": "text", "question": "What could we do better?" }]',
		displayOptions: {
			show: {
				resource: ['survey'],
				operation: ['create'],
				mode: ['manual'],
				questionInput: ['json'],
			},
		},
		description:
			'Array of question objects. Each needs a "type" and a "question" text plus the fields of that question type. Give a question or an option a "ref" to name it: the name is stored, comes back from Survey → Get, and is how Logic Rules and Translations reference it in this same call \u2014 identifiers are assigned by the server and are not accepted here. The response reports every identifier it assigned under "created".',
	},
	{
		displayName: 'Additional Fields',
		name: 'additionalFields',
		type: 'collection',
		placeholder: 'Add field',
		default: {},
		displayOptions: { show: { resource: ['survey'], operation: ['create'] } },
		// The web UI's order: Build (Welcome page, End page, Appearance), Logic, Settings,
		// the translations of the Language card's languages, and Share.
		options: [
			welcomePageSection('create'),
			endPageSection('create'),
			appearanceTab('create'),
			{
				displayName: 'Logic Rules',
				name: 'logicRules',
				type: 'json',
				// Only in JSON mode. Both this field and Translations address the
				// questions of the same request by the `ref` given alongside them,
				// and the Questions builder offers no `ref` — deliberately, because
				// naming things is what the JSON form is for. Offered in builder
				// mode the field was unusable: every rule named something no
				// question declared, and the create answered `400`.
				displayOptions: { show: { '/questionInput': ['json'] } },
				default: '',
				// Refs on both sides, because that is the only spelling that can work
				// here: the identifiers do not exist until this request is processed,
				// and a caller-chosen `option_id` is refused on a question being
				// created. `screening` and `not_eligible` are the names the matching
				// Questions (JSON) entry would give the question and the option.
				placeholder:
					'[{ "question_id": "screening", "condition": "equals", "values": ["not_eligible"], "action": "end-survey" }]',
				routing: {
					send: {
						preSend: [
							parseJsonIntoBody(
								'additionalFields.logicRules',
								'logic_rules',
								'Logic Rules',
								'array',
							),
						],
					},
				},
				description:
					'Available only with Questions set to JSON, because a rule names the questions and answer options of this same request by the `ref` you give them there and the Questions builder has no refs. A state list, not the operations Survey → Update takes \u2014 there is nothing to patch on a survey being created, so this takes the shape Survey → Get reports. The response reports every assigned identifier under `created`. An empty list is refused rather than sent \u2014 remove the field to create the survey without logic.',
			},
			tabSection(
				`${PARENT}.settings`,
				'Settings',
				settingsCards('create'),
				'Settings tab, card by card: Mode, General, Participation, Language, Notifications and URL Parameters. Only added fields are sent.',
			),
			{
				displayName: 'Translations',
				name: 'translations',
				type: 'json',
				// Only in JSON mode. Both this field and Translations address the
				// questions of the same request by the `ref` given alongside them,
				// and the Questions builder offers no `ref` — deliberately, because
				// naming things is what the JSON form is for. Offered in builder
				// mode the field was unusable: every rule named something no
				// question declared, and the create answered `400`.
				displayOptions: { show: { '/questionInput': ['json'] } },
				default: '',
				placeholder: '{ "metadata": { "en-US": { "title": "…" } } }',
				routing: {
					send: {
						preSend: [
							parseJsonIntoBody(
								'additionalFields.translations',
								'translations',
								'Translations',
								'object',
							),
						],
					},
				},
				description:
					'Available only with Questions set to JSON, because `questions` is keyed by the `ref` each question carries there and the Questions builder has no refs. `metadata` is keyed by locale; `questions` by locale and then by ref, with option labels keyed by option ref. Every locale used here has to be listed in Settings → Language → Additional Languages, or it comes back as a warning and is not written.',
			},
			tabSection(`${PARENT}.share`, 'Share', share, 'Share tab: the access control of the new survey. Only added fields are sent.'),
		],
	},
];
