import type { INodeProperties } from 'n8n-workflow';

import {
	applySurveyOutputSelection,
	buildQuestionsIntoBody,
	requireTitleInManualMode,
	setIdempotencyKey,
} from './GenericFunctions';
import { getOffsetPaginator } from './Pagination';
import { questionEntryFields } from './QuestionBuilder';
import { surveyLocator } from './SurveyLocator';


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
				description: 'Permanently delete a survey',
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
				description: 'Retrieve one survey including its questions and settings',
				routing: {
					request: { method: 'GET', url: '=/surveys/{{$parameter.surveyId}}' },
					output: {
						postReceive: [
							{ type: 'rootProperty', properties: { property: 'data' } },
							applySurveyOutputSelection,
						],
					},
				},
			},
			{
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
				// `GET /surveys/{id}/responses/questions`. The endpoint sits under
				// `/responses/` because that is the schema you need to interpret answers,
				// but what it returns describes the survey: question IDs, titles, types
				// and whether each is required. Hence the survey resource rather than
				// the response one.
				name: 'Get Questions',
				value: 'getQuestions',
				action: 'Get survey questions',
				description: 'Retrieve the question definitions used by the analytics operations',
				routing: {
					request: {
						method: 'GET',
						url: '=/surveys/{{$parameter.surveyId}}/responses/questions',
					},
					output: {
						postReceive: [{ type: 'rootProperty', properties: { property: 'data.questions' } }],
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
				description: 'Publish the working draft and return the public survey URL',
				routing: {
					request: { method: 'POST', url: '=/surveys/{{$parameter.surveyId}}/publish' },
					send: { preSend: [setIdempotencyKey] },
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
					send: { preSend: [setIdempotencyKey] },
					output: unwrapData,
				},
			},
		],
	},
];

export const surveyFields: INodeProperties[] = [
	{
		...surveyLocator,
		displayOptions: {
			show: {
				resource: ['survey'],
				operation: [
					'delete',
					'duplicate',
					'get',
					'getQuestions',
					'getStats',
					'publish',
					'unpublish',
					'update',
				],
			},
		},
	},

	/* -------------------------------------------------------------------- */
	/*                              survey:get                              */
	/* -------------------------------------------------------------------- */
	// `GET /surveys/{id}` returns 13 fields, which is over the threshold at which
	// n8n's UX guidelines require an `Output` parameter for a node usable as an AI
	// tool. None of the other operations reach it.
	{
		displayName: 'Output',
		name: 'output',
		type: 'options',
		default: 'simplified',
		displayOptions: { show: { resource: ['survey'], operation: ['get'] } },
		options: [
			{
				name: 'Simplified',
				value: 'simplified',
				description: 'Return the survey without its question list and design settings',
			},
			{
				name: 'Raw',
				value: 'raw',
				description: 'Return every field the API sends, including questions and design settings',
			},
			{
				name: 'Selected Fields',
				value: 'selected',
				description: 'Return only the fields you choose. The survey ID is always included.',
			},
		],
		description: 'How much of the survey to return',
	},
	{
		displayName: 'Fields',
		name: 'outputFields',
		type: 'multiOptions',
		default: ['title', 'is_published'],
		displayOptions: {
			show: { resource: ['survey'], operation: ['get'], output: ['selected'] },
		},
		options: [
			{ name: 'Access Mode', value: 'access_mode' },
			{ name: 'Created At', value: 'created_at' },
			{ name: 'Description', value: 'description' },
			{ name: 'Design Settings', value: 'design_settings' },
			{ name: 'Has Pending Draft Changes', value: 'has_pending_draft_changes' },
			{ name: 'Is Published', value: 'is_published' },
			{ name: 'Preview URL', value: 'preview_url' },
			{ name: 'Public URL', value: 'public_url' },
			{ name: 'Questions', value: 'questions' },
			{ name: 'Role', value: 'role' },
			{ name: 'Title', value: 'title' },
			{ name: 'Updated At', value: 'updated_at' },
		],
		description: 'The fields to return besides the survey ID',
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
		routing: { send: { type: 'body', property: 'metadata.title', value: '={{$value || undefined}}' } },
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
		routing: { send: { type: 'body', property: 'metadata.title', value: '={{$value || undefined}}' } },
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
		typeOptions: { multipleValues: true, sortable: true },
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
		default: '[]',
		displayOptions: {
			show: {
				resource: ['survey'],
				operation: ['create'],
				mode: ['manual'],
				questionInput: ['json'],
			},
		},
		description:
			'Array of question objects. Each needs a "type" and a "question" text plus the fields of that question type.',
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
				displayName: 'Auto Advance',
				name: 'autoAdvance',
				type: 'boolean',
				default: false,
				routing: { send: { type: 'body', property: 'settings.auto_advance' } },
				description:
					'Whether supported question types move the respondent on automatically after an answer',
			},
			{
				displayName: 'Description',
				name: 'description',
				type: 'string',
				default: '',
				routing: { send: { type: 'body', property: 'metadata.description' } },
				description: 'Survey description shown in intro contexts',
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
				type: 'json',
				default: '',
				routing: {
					send: { type: 'body', property: 'end_page', value: '={{ JSON.parse($value) }}' },
				},
				description: 'End page configuration shown after the last question',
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
				displayName: 'Welcome Page',
				name: 'welcomePage',
				type: 'json',
				default: '',
				routing: {
					send: { type: 'body', property: 'welcome_page', value: '={{ JSON.parse($value) }}' },
				},
				description: 'Welcome page configuration shown before the first question',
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
				displayName: 'Description',
				name: 'description',
				type: 'string',
				default: '',
				routing: { send: { type: 'body', property: 'metadata.description' } },
				description: 'Survey description shown in intro contexts',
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
				type: 'json',
				default: '',
				routing: {
					send: { type: 'body', property: 'end_page', value: '={{ JSON.parse($value) }}' },
				},
				description: 'End page configuration shown after the last question',
			},
			{
				displayName: 'Logic Rules',
				name: 'logicRules',
				type: 'json',
				default: '',
				routing: {
					send: { type: 'body', property: 'logic_rules', value: '={{ JSON.parse($value) }}' },
				},
				description:
					'Array of logic rule changes, each with an "op" of add, update or delete',
			},
			{
				displayName: 'Option Operations',
				name: 'optionOperations',
				type: 'json',
				default: '',
				routing: {
					send: { type: 'body', property: 'option_operations', value: '={{ JSON.parse($value) }}' },
				},
				description:
					'Array of answer-option changes, each with an "op" of add, rename, delete or reorder',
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
				default: '',
				routing: {
					send: {
						type: 'body',
						property: 'question_operations',
						value: '={{ JSON.parse($value) }}',
					},
				},
				description:
					'Array of question changes, each with an "op" of add, update, delete or reorder',
			},
			{
				displayName: 'Settings',
				name: 'settings',
				type: 'json',
				default: '',
				routing: {
					send: { type: 'body', property: 'settings', value: '={{ JSON.parse($value) }}' },
				},
				description: 'Partial survey settings patch using the snake_case setting keys',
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
				default: '',
				routing: {
					send: { type: 'body', property: 'translations', value: '={{ JSON.parse($value) }}' },
				},
				description: 'Per-locale translation patches keyed by question ID',
			},
			{
				displayName: 'Welcome Page',
				name: 'welcomePage',
				type: 'json',
				default: '',
				routing: {
					send: { type: 'body', property: 'welcome_page', value: '={{ JSON.parse($value) }}' },
				},
				description: 'Welcome page configuration shown before the first question',
			},
		],
	},
	{
		displayName: 'Idempotency Key',
		name: 'idempotencyKey',
		type: 'string',
		default: '',
		displayOptions: {
			show: {
				resource: ['survey'],
				operation: ['create', 'delete', 'duplicate', 'publish', 'unpublish', 'update'],
			},
		},
		placeholder: 'e.g. order-4711-survey',
		description: 'Key that deduplicates repeated writes for 24 hours. Leave empty to send a fresh random key with every request. See the <a href="https://docs.n8n.io/code/expressions/">expression docs</a> to derive one from the input item.',
	},
];
