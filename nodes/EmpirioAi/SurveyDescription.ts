import type { INodeProperties } from 'n8n-workflow';

import {
	buildQuestionsIntoBody,
	parseJsonIntoBody,
	requireSurveyId,
	requireTitleInManualMode,
	setAiTitleIntoBody,
	setCreateLogoIntoBody,
	setLogoUrlIntoBody,
	setScheduleIntoBody,
	setSectionIntoBody,
	setIdempotencyKey,
} from './GenericFunctions';
import { masterLocaleOptions, supportedLocaleOptions } from './LocaleOptions';
import { getOffsetPaginator } from './Pagination';
import { questionEntryFields } from './QuestionBuilder';
import { surveyLocator } from './SurveyLocator';
import { updateBuilderFields, buildUpdateIntoBody } from './UpdateBuilder';

/** Every successful REST v1 payload sits under `data`. */
const unwrapData: NonNullable<INodeProperties['routing']>['output'] = {
	postReceive: [{ type: 'rootProperty', properties: { property: 'data' } }],
};

const templateOptions = [
	{ name: 'Amber', value: 'amber' },
	{ name: 'Aurora', value: 'aurora' },
	{ name: 'Cosmos', value: 'cosmos' },
	{ name: 'Eclipse', value: 'eclipse' },
	{ name: 'Forest', value: 'forest' },
	{ name: 'Modern', value: 'modern' },
	{ name: 'Nebula', value: 'nebula' },
	{ name: 'Standard', value: 'standard' },
];

const displayModeOptions = [
	{ name: 'All Questions on One Page', value: 'all' },
	{ name: 'One Question Per Page', value: 'single' },
];

export const surveyOperations: INodeProperties[] = [
	{
		displayName: 'Operation',
		name: 'operation',
		type: 'options',
		noDataExpression: true,
		default: 'getAll',
		displayOptions: { show: { resource: ['survey'] } },
		options: [
			{
				name: 'Create',
				value: 'create',
				action: 'Create survey',
				description: 'Create a new survey draft',
				routing: {
					request: { method: 'POST', url: '/surveys' },
					// Validate before setIdempotencyKey so a rejected run doesn't burn a key.
					send: { preSend: [requireTitleInManualMode, setIdempotencyKey] },
					output: unwrapData,
				},
			},
			{
				name: 'Delete',
				value: 'delete',
				action: 'Delete survey',
				description:
					'Delete a survey and its responses — takes effect immediately and cannot be undone',
				routing: {
					request: { method: 'DELETE', url: '=/surveys/{{$parameter.surveyId}}' },
					send: { preSend: [setIdempotencyKey] },
					output: {
						postReceive: [{ type: 'set', properties: { value: '={{ { "deleted": true } }}' } }],
					},
				},
			},
			{
				name: 'Duplicate',
				value: 'duplicate',
				action: 'Duplicate survey',
				description: 'Copy a survey into a new unpublished draft',
				routing: {
					request: { method: 'POST', url: '=/surveys/{{$parameter.surveyId}}/duplicate' },
					send: { preSend: [setIdempotencyKey] },
					output: unwrapData,
				},
			},
			{
				name: 'Get',
				value: 'get',
				action: 'Get survey',
				description:
					'Retrieve the complete working draft and latest published version. plan_gate.status reports whether the owner plan makes publishing clear, blocked, or currently unresolved; a blocked gate names every feature and required plan. Translation entries with status "pending" may contain master-locale placeholder text, not a completed target-locale translation.',
				routing: {
					request: { method: 'GET', url: '=/surveys/{{$parameter.surveyId}}' },
					output: unwrapData,
				},
			},
			{
				// "Get Many" is n8n's own word for a list read, and its linter holds
				// every node to it. MCP and REST say `list_*`, Make says "List": each
				// integration follows its platform rather than the other surfaces.
				name: 'Get Many',
				value: 'getAll',
				action: 'Get many surveys',
				description: 'Retrieve a list of surveys owned by or shared with the account',
				routing: {
					request: { method: 'GET', url: '/surveys' },
					send: { paginate: true },
					operations: {
						pagination: getOffsetPaginator({ itemsProperty: 'surveys', pageSize: 100 }),
					},
				},
			},
			{
				// Also under `/responses/` in the API, also survey-level: the payload
				// even names its own identifier field `surveyId`.
				name: 'Get Stats',
				value: 'getStats',
				action: 'Get survey statistics',
				description:
					'Retrieve view count, started and completed responses, completion rate and completion time',
				routing: {
					request: { method: 'GET', url: '=/surveys/{{$parameter.surveyId}}/responses/stats' },
					output: unwrapData,
				},
			},
			{
				name: 'Publish',
				value: 'publish',
				action: 'Publish survey',
				description:
					'Publish the working draft and return the public survey URL. The operation fails with plan_features_exceeded when plan_gate is blocked; inspect Get first to handle that branch before publishing.',
				routing: {
					request: { method: 'POST', url: '=/surveys/{{$parameter.surveyId}}/publish' },
					send: { preSend: [setIdempotencyKey] },
					output: unwrapData,
				},
			},
			{
				name: 'Revert Draft',
				value: 'revertDraft',
				action: 'Revert survey draft',
				description:
					'Discard every unpublished change in the working draft and put the published version back. Nothing this node can call brings the discarded work back. Only a survey that has been published can be reverted.',
				// Two model-fillable inputs, `surveyId` and `idempotencyKey` — the
				// floor for a write in this node, and the same pair `Delete`,
				// `Publish` and `Unpublish` publish. Pinned in
				// `test/survey-revert-draft.test.ts` against the real schema build.
				//
				// No confirmation toggle, deliberately. `confirmDeleteAll` exists on
				// `response:delete` because that operation has a *selector*: a
				// model-filled `Delete Mode` can escalate a named list of IDs into
				// "every response of the survey", and the toggle is the second lock
				// on that escalation. This operation has no selector to escalate
				// from — it always takes the whole draft of the one survey the node
				// addresses — so a toggle would bound nothing that pinning the
				// **Survey** field does not already bound, while making every
				// legitimate use refuse until switched on. And it would not be an
				// access control either way: the AI schema is built from stored
				// values, so `noDataExpression` on such a toggle would keep it out
				// of the editor's expression menu and not out of the schema.
				routing: {
					request: { method: 'POST', url: '=/surveys/{{$parameter.surveyId}}/revert-draft' },
					send: { preSend: [setIdempotencyKey] },
					// Unwrapped whole rather than reduced to a marker the way `delete`
					// is: no call this node can make hands the discarded draft back, so
					// `discarded_changes` — the sections that differed, the question
					// counts either side, and the wording of every question the draft
					// had added, removed or changed — is the only account of the work
					// this workflow gets.
					output: unwrapData,
				},
			},
			{
				name: 'Unpublish',
				value: 'unpublish',
				action: 'Unpublish survey',
				description: 'Take a survey offline and move it back to draft status',
				routing: {
					request: { method: 'POST', url: '=/surveys/{{$parameter.surveyId}}/unpublish' },
					send: { preSend: [setIdempotencyKey] },
					output: unwrapData,
				},
			},
			{
				name: 'Update',
				value: 'update',
				action: 'Update survey',
				description: 'Apply changes to the working draft without publishing them',
				routing: {
					request: { method: 'PATCH', url: '=/surveys/{{$parameter.surveyId}}' },
					send: { preSend: [buildUpdateIntoBody, setIdempotencyKey] },
					output: unwrapData,
				},
			},
		],
	},
];

export const surveyFields: INodeProperties[] = [
	...updateBuilderFields,
	{
		...surveyLocator,
		// Registered here and not on the shared locator itself: the trigger node
		// reuses the same object, and a `routing` block means nothing to a
		// webhook node.
		routing: { send: { preSend: [requireSurveyId] } },
		displayOptions: {
			show: {
				resource: ['survey'],
				operation: [
					'delete',
					'duplicate',
					'get',
					'getStats',
					'publish',
					'revertDraft',
					'unpublish',
					'update',
				],
			},
		},
	},

	/* -------------------------------------------------------------------- */
	/*                          survey:revertDraft                          */
	/* -------------------------------------------------------------------- */
	{
		// The one place an author reads what this costs *after* choosing it.
		// n8n shows an option's own `description` only while the Operation
		// dropdown is open; once it closes, the panel shows the parameter's
		// description, and the Operation parameter has none. So on a saved node
		// the sentence that says "this destroys unpublished work" would not be on
		// screen at all — and unlike `response:delete`, this operation has no
		// selector or confirmation field to carry the warning instead.
		//
		// It also has to say what is *not* lost. A revert leaves no mark on any
		// read surface — the published survey, its public link and its responses
		// are exactly as they were — which cuts both ways: an author can run it
		// without noticing the loss, and an author can avoid it believing it takes
		// the survey offline.
		displayName:
			'This replaces the working draft with the <b>currently published</b> version. Every unpublished change in the draft is discarded, not just the last one, and it <b>cannot be recovered</b> — no call this node can make brings the draft back. What it does <b>not</b> touch is the published survey: it stays live on the same public link, and its responses are unaffected. A survey that has <b>never been published</b> has nothing to fall back on and is refused with a <code>400</code> naming both ways on — publish the draft first, or delete the survey. A draft that already matched the published version is a <b>success</b>, not a failure: the item comes back with <code>discarded: false</code> and an empty summary. The before and after question counts are snapshot sizes, not a change indicator: equal counts can still accompany added, removed or modified questions. The item this operation emits carries <code>discarded_changes</code>, which is the only account of what was in the draft this workflow gets — keep it if the questions may have to be re-entered.',
		name: 'revertDraftNotice',
		type: 'notice',
		default: '',
		displayOptions: { show: { resource: ['survey'], operation: ['revertDraft'] } },
	},

	/* -------------------------------------------------------------------- */
	/*                             survey:getAll                            */
	/* -------------------------------------------------------------------- */
	{
		displayName: 'Return All',
		name: 'returnAll',
		type: 'boolean',
		default: false,
		displayOptions: { show: { resource: ['survey'], operation: ['getAll'] } },
		description: 'Whether to return all results or only up to a given limit',
	},
	{
		displayName: 'Limit',
		name: 'limit',
		type: 'number',
		default: 50,
		typeOptions: { minValue: 1 },
		displayOptions: { show: { resource: ['survey'], operation: ['getAll'], returnAll: [false] } },
		routing: { send: { type: 'query', property: 'limit' } },
		description: 'Max number of results to return',
	},
	{
		displayName: 'Options',
		name: 'options',
		type: 'collection',
		placeholder: 'Add option',
		default: {},
		displayOptions: { show: { resource: ['survey'], operation: ['getAll'] } },
		options: [
			{
				displayName: 'Status',
				name: 'status',
				type: 'options',
				options: [
					{ name: 'All', value: 'all' },
					{ name: 'Draft', value: 'draft' },
					{ name: 'Published', value: 'published' },
				],
				default: 'all',
				routing: { send: { type: 'query', property: 'status' } },
				description: 'Only return surveys with this publication status',
			},
		],
	},

	/* -------------------------------------------------------------------- */
	/*                       survey:create / survey:update                  */
	/* -------------------------------------------------------------------- */
	{
		displayName: 'Mode',
		name: 'mode',
		required: true,
		type: 'options',
		options: [
			{
				name: 'AI',
				value: 'ai',
				description: 'Let empirio generate the content from a prompt',
			},
			{
				name: 'Manual',
				value: 'manual',
				description: 'Send explicit content and let no model touch it',
			},
		],
		default: 'ai',
		displayOptions: { show: { resource: ['survey'], operation: ['create', 'update'] } },
		routing: { send: { type: 'body', property: 'mode' } },
		description: 'How the survey content is produced',
	},
	{
		displayName: 'Prompt',
		name: 'aiPrompt',
		type: 'string',
		typeOptions: { rows: 4 },
		default: '',
		required: true,
		displayOptions: {
			show: { resource: ['survey'], operation: ['create', 'update'], mode: ['ai'] },
		},
		placeholder: 'e.g. A short customer satisfaction survey for an online shop',
		routing: { send: { type: 'body', property: 'ai_prompt' } },
		description: 'What the generated survey should cover',
	},
	// Two definitions of the same parameter, gated on Mode, because `required`
	// cannot be conditional: a title is mandatory when the content is written by
	// hand, and optional when a model generates one. Their displayOptions are
	// disjoint, so exactly one is ever shown.
	{
		displayName: 'Title',
		name: 'title',
		type: 'string',
		default: '',
		required: true,
		displayOptions: {
			show: { resource: ['survey'], operation: ['create'], mode: ['manual'] },
		},
		placeholder: 'e.g. Customer Satisfaction Q1',
		routing: {
			send: { type: 'body', property: 'metadata.title', value: '={{$value || undefined}}' },
		},
		description: 'Title shown to respondents and in the dashboard',
	},
	{
		displayName: 'Title',
		name: 'title',
		type: 'string',
		default: '',
		displayOptions: {
			show: { resource: ['survey'], operation: ['create'], mode: ['ai'] },
		},
		placeholder: 'e.g. Customer Satisfaction Q1',
		// Routed through a preSend rather than `send: { property: 'metadata.title' }`:
		// a dotted body property materialises its parent even when the value is
		// undefined, so the declarative form always shipped `metadata: {}` and took
		// away the very escape this field's "leave empty" promises. See
		// `setAiTitleIntoBody`.
		routing: { send: { preSend: [setAiTitleIntoBody] } },
		description: 'Overrides the generated title. Leave empty to keep the one the model writes.',
	},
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
			'Array of question objects. Each needs a "type" and a "question" text plus the fields of that question type. Give a question or an option a "ref" to name it: the name is stored, comes back from Get a Survey, and is how Logic Rules and Translations reference it in this same call \u2014 identifiers are assigned by the server and are not accepted here. The response reports every identifier it assigned under "created".',
	},
	{
		displayName: 'Additional Fields',
		name: 'additionalFields',
		type: 'collection',
		placeholder: 'Add field',
		default: {},
		displayOptions: { show: { resource: ['survey'], operation: ['create'] } },
		options: [
			{
				displayName: 'Additional Locales',
				name: 'additionalLocales',
				type: 'string',
				default: '',
				placeholder: 'e.g. en-US, fr-FR',
				routing: {
					send: {
						type: 'body',
						property: 'settings.additional_locales',
						value:
							'={{ $value ? $value.split(",").map(l => l.trim()).filter(l => l) : undefined }}',
					},
				},
				description:
					'Further locales the survey can be answered in, comma-separated and in BCP 47 form (for example `en-US`). A locale has to be listed here before a translation can be written for it.',
			},
			{
				displayName: 'Auto Advance',
				name: 'autoAdvance',
				type: 'boolean',
				default: false,
				routing: { send: { type: 'body', property: 'settings.auto_advance' } },
				description:
					'Whether supported question types move the respondent on automatically after an answer',
			},
			{
				// Preserve saved mappings without offering an editable field.
				displayName: 'Description',
				name: 'description',
				type: 'hidden',
				default: '',
				routing: { send: { type: 'body', property: 'metadata.description' } },
			},
			{
				displayName: 'Display Mode',
				name: 'displayMode',
				type: 'options',
				options: displayModeOptions,
				default: 'single',
				routing: { send: { type: 'body', property: 'metadata.display_mode' } },
				description: 'How questions are laid out for respondents',
			},
			{
				displayName: 'End Page',
				name: 'endPage',
				type: 'collection',
				placeholder: 'Add Field',
				default: {},
				routing: {
					send: {
						preSend: [
							setSectionIntoBody(
								'additionalFields.endPage',
								'end_page',
								{
									enabled: 'enabled',
									title: 'title',
									description: 'description',
									showTitle: 'show_title',
									showDescription: 'show_description',
									showButton: 'show_button',
									buttonText: 'button_text',
									buttonUrl: 'button_url',
									autoRedirect: 'auto_redirect',
									redirectDelay: 'redirect_delay',
								},
								{ enabled: true },
							),
						],
					},
				},
				description: 'End page shown after the final question. Only what you add here is changed.',
				options: [
					{
						displayName: 'Auto-Redirect',
						name: 'autoRedirect',
						type: 'boolean',
						default: false,
						description:
							'Whether to send respondents to the button link on their own, without them pressing it',
					},
					{
						displayName: 'Button Text',
						name: 'buttonText',
						type: 'string',
						default: '',
						description: 'Label of the call-to-action button',
					},
					{
						displayName: 'Button URL',
						name: 'buttonUrl',
						type: 'string',
						default: '',
						description: 'Where the button leads, and the redirect target when auto-redirect is on',
					},
					{
						displayName: 'Description',
						name: 'description',
						type: 'string',
						typeOptions: { rows: 3 },
						default: '',
						description: 'End page text. Leave out to keep the default wording.',
					},
					{
						displayName: 'Enabled',
						name: 'enabled',
						type: 'boolean',
						default: true,
						description: 'Whether respondents see an end page after the final question',
					},
					{
						displayName: 'Redirect Delay',
						name: 'redirectDelay',
						type: 'string',
						default: '',
						placeholder: '5s',
						description: 'How long to wait before redirecting',
					},
					{
						displayName: 'Show Button',
						name: 'showButton',
						type: 'boolean',
						default: false,
						description: 'Whether to show a call-to-action button on the end page',
					},
					{
						displayName: 'Show Description',
						name: 'showDescription',
						type: 'boolean',
						default: true,
						description: 'Whether to show the text. Turn off to hide it even when one is set.',
					},
					{
						displayName: 'Show Title',
						name: 'showTitle',
						type: 'boolean',
						default: true,
						description: 'Whether to show the title. Turn off to hide it even when one is set.',
					},
					{
						displayName: 'Title',
						name: 'title',
						type: 'string',
						default: '',
						description: 'End page title. Leave out to keep the default thank-you title.',
					},
				],
			},
			{
				displayName: 'Hide Branding',
				name: 'hideBranding',
				type: 'boolean',
				default: false,
				routing: { send: { type: 'body', property: 'settings.hide_branding' } },
				description: 'Whether to hide empirio.ai branding in the survey footer',
			},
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
					'Available only with Questions set to JSON, because a rule names the questions and answer options of this same request by the `ref` you give them there and the Questions builder has no refs. A state list, not the operations Survey: Update takes \u2014 there is nothing to patch on a survey being created, so this takes the shape Survey: Get reports. The response reports every assigned identifier under Created. An empty list is refused rather than sent \u2014 remove the field to create the survey without logic.',
			},
			{
				displayName: 'Logo URL',
				name: 'logoUrl',
				type: 'string',
				default: '',
				placeholder: 'e.g. https://cdn.example.com/logo.png',
				routing: { send: { preSend: [setCreateLogoIntoBody] } },
				description:
					'The survey logo, as an `https` URL. empirio.ai fetches the image, checks it is a PNG, JPEG or WebP within the size limits, and stores it. A storage path is not accepted here — it would have to contain the ID of a survey that does not exist yet; Survey: Update takes both forms.',
			},
			{
				displayName: 'Master Locale',
				name: 'masterLocale',
				type: 'options',
				options: masterLocaleOptions,
				default: '',
				routing: {
					send: {
						type: 'body',
						property: 'settings.master_locale',
						value: '={{ $value || undefined }}',
					},
				},
				description:
					"The survey's primary locale, in BCP 47 form. Leave empty to take the account's preferred locale.",
			},
			{
				displayName: 'Multi Language Enabled',
				name: 'multiLanguageEnabled',
				type: 'boolean',
				default: false,
				routing: { send: { type: 'body', property: 'settings.multi_language_enabled' } },
				description: 'Whether respondents may switch the survey language',
			},
			{
				displayName: 'Primary Color',
				name: 'primaryColor',
				type: 'color',
				default: '',
				routing: { send: { type: 'body', property: 'design.primary_color' } },
				description: 'Accent color used throughout the survey',
			},
			{
				displayName: 'Run End',
				name: 'scheduleEnd',
				type: 'dateTime',
				default: '',
				routing: { send: { preSend: [setScheduleIntoBody('additionalFields')] } },
				description:
					'When the survey deactivates itself. Must be later than Run Start. Leave empty to keep it open. Send the literal `null` to remove an end that is already set.',
			},
			{
				displayName: 'Run Start',
				name: 'scheduleStart',
				type: 'dateTime',
				default: '',
				routing: { send: { preSend: [setScheduleIntoBody('additionalFields')] } },
				description:
					'When the survey activates itself, without anybody publishing again. Leave empty to open it as soon as it is published. Send the literal `null` to remove a start that is already set.',
			},
			{
				displayName: 'Show Progress',
				name: 'showProgress',
				type: 'boolean',
				default: true,
				routing: { send: { type: 'body', property: 'settings.show_progress' } },
				description: 'Whether respondents see a progress indicator',
			},
			{
				displayName: 'Show Question Numbers',
				name: 'showQuestionNumbers',
				type: 'boolean',
				default: true,
				routing: { send: { type: 'body', property: 'settings.show_question_numbers' } },
				description: 'Whether questions are numbered for respondents',
			},
			{
				displayName: 'Template',
				name: 'template',
				type: 'options',
				options: templateOptions,
				default: 'standard',
				routing: { send: { type: 'body', property: 'design.template' } },
				description: 'Visual template applied to the survey',
			},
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
					'Available only with Questions set to JSON, because `questions` is keyed by the `ref` each question carries there and the Questions builder has no refs. `metadata` is keyed by locale; `questions` by locale and then by ref, with option labels keyed by option ref. Every locale used here has to be listed in Additional Locales, or it comes back as a warning and is not written.',
			},
			{
				displayName: 'Welcome Page',
				name: 'welcomePage',
				type: 'collection',
				placeholder: 'Add Field',
				default: {},
				routing: {
					send: {
						preSend: [
							setSectionIntoBody(
								'additionalFields.welcomePage',
								'welcome_page',
								{
									enabled: 'enabled',
									title: 'title',
									description: 'description',
								},
								{ enabled: true },
							),
						],
					},
				},
				description:
					'Welcome page shown before the first question. Only what you add here is changed.',
				options: [
					{
						displayName: 'Description',
						name: 'description',
						type: 'string',
						typeOptions: { rows: 3 },
						default: '',
						description: 'Text under the title — for example how long the survey takes',
					},
					{
						displayName: 'Enabled',
						name: 'enabled',
						type: 'boolean',
						default: true,
						description: 'Whether respondents see a welcome page before the first question',
					},
					{
						displayName: 'Title',
						name: 'title',
						type: 'string',
						default: '',
						description: 'Welcome page title',
					},
				],
			},
		],
	},
	{
		displayName: 'Update Fields',
		name: 'updateFields',
		type: 'collection',
		placeholder: 'Add field',
		default: {},
		displayOptions: {
			show: { resource: ['survey'], operation: ['update'], mode: ['manual'] },
		},
		options: [
			{
				// Preserve saved mappings without offering an editable field.
				displayName: 'Description',
				name: 'description',
				type: 'hidden',
				default: '',
				routing: { send: { type: 'body', property: 'metadata.description' } },
			},
			{
				displayName: 'Display Mode',
				name: 'displayMode',
				type: 'options',
				options: displayModeOptions,
				default: 'single',
				routing: { send: { type: 'body', property: 'metadata.display_mode' } },
				description: 'How questions are laid out for respondents',
			},
			{
				displayName: 'End Page',
				name: 'endPage',
				type: 'collection',
				placeholder: 'Add Field',
				default: {},
				routing: {
					send: {
						preSend: [
							setSectionIntoBody('updateFields.endPage', 'end_page', {
								enabled: 'enabled',
								title: 'title',
								description: 'description',
								showTitle: 'show_title',
								showDescription: 'show_description',
								showButton: 'show_button',
								buttonText: 'button_text',
								buttonUrl: 'button_url',
								autoRedirect: 'auto_redirect',
								redirectDelay: 'redirect_delay',
							}),
						],
					},
				},
				description: 'End page shown after the final question. Only what you add here is changed.',
				options: [
					{
						displayName: 'Auto-Redirect',
						name: 'autoRedirect',
						type: 'boolean',
						default: false,
						description:
							'Whether to send respondents to the button link on their own, without them pressing it',
					},
					{
						displayName: 'Button Text',
						name: 'buttonText',
						type: 'string',
						default: '',
						description: 'Label of the call-to-action button',
					},
					{
						displayName: 'Button URL',
						name: 'buttonUrl',
						type: 'string',
						default: '',
						description: 'Where the button leads, and the redirect target when auto-redirect is on',
					},
					{
						displayName: 'Description',
						name: 'description',
						type: 'string',
						typeOptions: { rows: 3 },
						default: '',
						description: 'End page text. Leave out to keep the default wording.',
					},
					{
						displayName: 'Enabled',
						name: 'enabled',
						type: 'boolean',
						default: true,
						description: 'Whether respondents see an end page after the final question',
					},
					{
						displayName: 'Redirect Delay',
						name: 'redirectDelay',
						type: 'string',
						default: '',
						placeholder: '5s',
						description: 'How long to wait before redirecting',
					},
					{
						displayName: 'Show Button',
						name: 'showButton',
						type: 'boolean',
						default: false,
						description: 'Whether to show a call-to-action button on the end page',
					},
					{
						displayName: 'Show Description',
						name: 'showDescription',
						type: 'boolean',
						default: true,
						description: 'Whether to show the text. Turn off to hide it even when one is set.',
					},
					{
						displayName: 'Show Title',
						name: 'showTitle',
						type: 'boolean',
						default: true,
						description: 'Whether to show the title. Turn off to hide it even when one is set.',
					},
					{
						displayName: 'Title',
						name: 'title',
						type: 'string',
						default: '',
						description: 'End page title. Leave out to keep the default thank-you title.',
					},
				],
			},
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
			{
				displayName: 'Logo Path',
				name: 'logoUrl',
				type: 'string',
				default: '',
				placeholder: 'e.g. 3f8d4b21-…/9a1c7e05-…/logo.png',
				routing: { send: { preSend: [setLogoUrlIntoBody] } },
				description:
					'The survey logo as the storage asset path Survey: Get returns under Design — not an absolute URL. Send `null` to remove it. There is no counterpart on Create: the path contains the survey ID, which does not exist yet.',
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
			{
				displayName: 'Primary Color',
				name: 'primaryColor',
				type: 'color',
				default: '',
				routing: { send: { type: 'body', property: 'design.primary_color' } },
				description: 'Accent color used throughout the survey',
			},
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
				displayName: 'Run End',
				name: 'scheduleEnd',
				type: 'dateTime',
				default: '',
				routing: { send: { preSend: [setScheduleIntoBody('updateFields')] } },
				description:
					'When the survey deactivates itself. Must be later than Run Start. Leave empty to keep it open. Send the literal `null` to remove an end that is already set.',
			},
			{
				displayName: 'Run Start',
				name: 'scheduleStart',
				type: 'dateTime',
				default: '',
				routing: { send: { preSend: [setScheduleIntoBody('updateFields')] } },
				description:
					'When the survey activates itself, without anybody publishing again. Leave empty to open it as soon as it is published. Send the literal `null` to remove a start that is already set.',
			},
			{
				displayName: 'Settings',
				name: 'settings',
				type: 'collection',
				placeholder: 'Add Setting',
				default: {},
				routing: {
					send: {
						preSend: [
							setSectionIntoBody('updateFields.settings', 'settings', {
								showProgress: 'show_progress',
								showQuestionNumbers: 'show_question_numbers',
								autoAdvance: 'auto_advance',
								hideBranding: 'hide_branding',
								masterLocale: 'master_locale',
								multiLanguageEnabled: 'multi_language_enabled',
								additionalLocales: 'additional_locales',
							}),
						],
					},
				},
				description: 'Survey settings to change. Only what you add here is changed.',
				options: [
					{
						displayName: 'Additional Locales',
						name: 'additionalLocales',
						type: 'multiOptions',
						options: [...supportedLocaleOptions],
						default: [],
						description:
							'Languages offered alongside the survey language. A locale has to be listed here before Translations can write it.',
					},
					{
						displayName: 'Auto-Advance',
						name: 'autoAdvance',
						type: 'boolean',
						default: true,
						description:
							'Whether to move on automatically once a question is answered. Turn off to make respondents press continue.',
					},
					{
						displayName: 'Hide Branding',
						name: 'hideBranding',
						type: 'boolean',
						default: false,
						description: 'Whether to hide empirio.ai branding in the survey footer',
					},
					{
						displayName: 'Master Locale',
						name: 'masterLocale',
						type: 'options',
						options: [...supportedLocaleOptions],
						default: 'en-US',
						description: 'The language the survey itself is written in',
					},
					{
						displayName: 'Multi-Language Enabled',
						name: 'multiLanguageEnabled',
						type: 'boolean',
						default: false,
						description: 'Whether respondents can pick the language they answer in',
					},
					{
						displayName: 'Show Progress',
						name: 'showProgress',
						type: 'boolean',
						default: true,
						description: 'Whether to show a progress indicator while the survey is filled in',
					},
					{
						displayName: 'Show Question Numbers',
						name: 'showQuestionNumbers',
						type: 'boolean',
						default: true,
						description: 'Whether to show numeric question labels (1, 2, 3…)',
					},
				],
			},
			{
				displayName: 'Template',
				name: 'template',
				type: 'options',
				options: templateOptions,
				default: 'standard',
				routing: { send: { type: 'body', property: 'design.template' } },
				description: 'Visual template applied to the survey',
			},
			{
				displayName: 'Title',
				name: 'title',
				type: 'string',
				default: '',
				routing: { send: { type: 'body', property: 'metadata.title' } },
				description: 'Title shown to respondents and in the dashboard',
			},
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
					'Translation patches, in two sections: `metadata` for the survey\u2019s own copy and `questions` for the question content. The locale sits **inside** each section, not around it \u2014 `{ "questions": { "&lt;locale&gt;": { "&lt;question_id&gt;": \u2026 } } }`, not `{ "&lt;locale&gt;": \u2026 }`, which is a different shape and is refused with `400` rather than written. A metadata locale takes `title`, `welcomePage`, `endPage` and `status`; a question takes `question`, `subtitle`, `options` (keyed by `option_id`), `scale_labels` (scale questions only \u2014 the key on any other type refuses the call), `matrix_rows`, `matrix_columns`, `content`, `privacy_checkbox_label` and `status`. `status` is the freshness marker \u2014 `pending`, `ai_generated`, `reviewed` or `outdated`; left out, text this request actually changes is marked `reviewed`, so send `ai_generated` explicitly for model output. The locale must already be listed in the survey\u2019s `settings.additional_locales`. Example: `{ "metadata": { "en-US": { "title": "Customer survey" } }, "questions": { "en-US": { "q_text": { "question": "What is your company called?" } } } }`.',
			},
			{
				displayName: 'Welcome Page',
				name: 'welcomePage',
				type: 'collection',
				placeholder: 'Add Field',
				default: {},
				routing: {
					send: {
						preSend: [
							setSectionIntoBody('updateFields.welcomePage', 'welcome_page', {
								enabled: 'enabled',
								title: 'title',
								description: 'description',
							}),
						],
					},
				},
				description:
					'Welcome page shown before the first question. Only what you add here is changed.',
				options: [
					{
						displayName: 'Description',
						name: 'description',
						type: 'string',
						typeOptions: { rows: 3 },
						default: '',
						description: 'Text under the title — for example how long the survey takes',
					},
					{
						displayName: 'Enabled',
						name: 'enabled',
						type: 'boolean',
						default: true,
						description: 'Whether respondents see a welcome page before the first question',
					},
					{
						displayName: 'Title',
						name: 'title',
						type: 'string',
						default: '',
						description: 'Welcome page title',
					},
				],
			},
		],
	},
	{
		displayName: 'Idempotency Key',
		name: 'idempotencyKey',
		// Retain saved values without exposing a technical input in the editor.
		type: 'hidden',
		default: '',
		displayOptions: {
			show: {
				resource: ['survey'],
				operation: [
					'create',
					'delete',
					'duplicate',
					'publish',
					'revertDraft',
					'unpublish',
					'update',
				],
			},
		},
	},
];
