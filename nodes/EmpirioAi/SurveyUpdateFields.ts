import type { INodeProperties } from 'n8n-workflow';

import { parseJsonIntoBody } from './GenericFunctions';
import { participationCard, settingsCards } from './ModeSettings';
import { endPageSection, welcomePageSection } from './SurveyPages';
import { aiShareTab, appearanceTab, shareTab, tabSection } from './SurveyTabs';

const PARENT = 'updateFields';

export const surveyUpdateFields: INodeProperties[] = [
	{
		displayName: 'Update Fields',
		name: 'updateFields',
		type: 'collection',
		placeholder: 'Add field',
		default: {},
		displayOptions: {
			show: { resource: ['survey'], operation: ['update'], mode: ['manual'] },
		},
		// The web UI's order: Build (Welcome page, the questions and their options, End page,
		// Appearance), Logic, Settings, the translations of the Language card's languages,
		// and Share.
		options: [
			welcomePageSection('update'),
			{
				displayName: 'Question Operations',
				name: 'questionOperations',
				type: 'json',
				displayOptions: { show: { '/editInput': ['json'] } },
				default: '',
				routing: {
					send: {
						preSend: [
							parseJsonIntoBody(
								'updateFields.questionOperations',
								'question_operations',
								'Question Operations',
								'array',
							),
						],
					},
				},
				description:
					'Array of question changes, each with an "op" of add, update, delete or reorder. An "add" also needs a "position" — {"type": "end"}, {"type": "index", "value": 0} or {"type": "before"/"after", "question_id": "…"} — and may carry a "ref" naming the question; wherever a "question_id" is expected a "ref" is accepted too. An empty list asks for no change and is refused rather than sent — remove the field to leave the questions alone.',
			},
			{
				displayName: 'Option Operations',
				name: 'optionOperations',
				type: 'json',
				displayOptions: { show: { '/editInput': ['json'] } },
				default: '',
				routing: {
					send: {
						preSend: [
							parseJsonIntoBody(
								'updateFields.optionOperations',
								'option_operations',
								'Option Operations',
								'array',
							),
						],
					},
				},
				description:
					'Array of answer-option changes, each with an "op" of add, rename, delete or reorder. An "add" may carry a "ref" to name the new option; wherever an "option_id" is expected a "ref" is accepted too. An empty list asks for no change and is refused rather than sent \u2014 remove the field to leave the options alone.',
			},
			endPageSection('update'),
			appearanceTab('update'),
			{
				displayName: 'Logic Rule Operations',
				name: 'logicRuleOperations',
				type: 'json',
				displayOptions: { show: { '/editInput': ['json'] } },
				default: '',
				routing: {
					send: {
						preSend: [
							parseJsonIntoBody(
								'updateFields.logicRuleOperations',
								'logic_rule_operations',
								'Logic Rule Operations',
								'array',
							),
						],
					},
				},
				description:
					'Array of logic rule operations, each with an "op" of add, update or delete. The field is named for what it takes: \u201Clogic rules\u201D is what `survey:get` reports back as state, and sending that list here is refused. An empty list asks for no change and is refused rather than sent \u2014 remove the field to leave the logic rules alone.',
			},
			tabSection(
				`${PARENT}.settings`,
				'Settings',
				settingsCards('update'),
				'Settings tab, card by card: Mode, General, Participation, Language, Notifications and URL Parameters. Only added fields are sent.',
			),
			{
				displayName: 'Translations',
				name: 'translations',
				type: 'json',
				displayOptions: { show: { '/editInput': ['json'] } },
				default: '',
				routing: {
					send: {
						preSend: [
							parseJsonIntoBody(
								'updateFields.translations',
								'translations',
								'Translations',
								'object',
							),
						],
					},
				},
				description:
					'Translation patches, in two sections: `metadata` for the survey\u2019s own copy and `questions` for the question content. The locale sits **inside** each section, not around it \u2014 `{ "questions": { "&lt;locale&gt;": { "&lt;question_id&gt;": \u2026 } } }`, not `{ "&lt;locale&gt;": \u2026 }`, which is a different shape and is refused with `400` rather than written. A metadata locale takes `title`, `welcome_page` (`title`, `description`), `end_page` (`title`, `description`, `custom_button_text`), `confirmation` (`subject`, `body`: the confirmation email for respondents who answered in that language) and `status`; a question takes `question`, `subtitle`, `options` (keyed by `option_id`), `scale_labels` (scale questions only \u2014 the key on any other type refuses the call), `matrix_rows`, `matrix_columns`, `content`, `privacy_checkbox_label` and `status`. `status` is the freshness marker \u2014 `pending`, `ai_generated`, `reviewed` or `outdated`; left out, text this request actually changes is marked `reviewed`, so send `ai_generated` explicitly for model output. The locale must already be listed in Settings → Language → Additional Languages (`settings.language.additional_locales`). Example: `{ "metadata": { "en-US": { "title": "Customer survey" } }, "questions": { "en-US": { "q_text": { "question": "What is your company called?" } } } }`.',
			},
			shareTab,
		],
	},
	{
		// In AI mode the prompt makes every change except these two, which apply
		// immediately rather than through the draft.
		displayName: 'Update Fields',
		name: 'updateFields',
		type: 'collection',
		placeholder: 'Add field',
		default: {},
		displayOptions: { show: { resource: ['survey'], operation: ['update'], mode: ['ai'] } },
		description:
			'Changes that apply immediately in AI mode: Settings → Participation (the run window) and results/presentation sharing under Share. The prompt makes every other change.',
		options: [
			tabSection(
				`${PARENT}.settings`,
				'Settings',
				[participationCard('update', true)],
				'Settings tab: the run window of the Participation card, which applies immediately. Only added fields are sent.',
			),
			aiShareTab,
		],
	},
];
