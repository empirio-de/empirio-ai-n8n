import { surveyModeFields, surveyModeOperation } from './SurveyModeDescription';
import type { INodeProperties, INodePropertyOptions } from 'n8n-workflow';

import { analyticsOptions } from './AnalyticsFilters';
import { answerFiltersField, setAnswerFiltersIntoQuery } from './AnswerFilters';
import { requireSurveyId, requireTitleInManualMode, setIdempotencyKey } from './GenericFunctions';
import { setMoveDestinationIntoBody } from './Organization';
import { getOffsetPaginator } from './Pagination';
import { responseFiltersField } from './ResponseMetadata';
import { surveyCreateFields } from './SurveyCreateFields';
import { surveyLocator } from './SurveyLocator';
import { surveyUpdateFields } from './SurveyUpdateFields';
import { buildUpdateIntoBody, updateBuilderFields } from './UpdateBuilder';

/** Every successful REST v1 payload sits under `data`. */
const unwrapData: NonNullable<INodeProperties['routing']>['output'] = {
	postReceive: [{ type: 'rootProperty', properties: { property: 'data' } }],
};

const show = (operation: string[]) => ({ show: { resource: ['survey'], operation } });

const surveyOperationOptions: INodePropertyOptions[] = [
	surveyModeOperation,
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
			'Retrieve draft and published definitions plus participation/preview links. Owners also receive current live-room admission and, with responses scope, results/presentation links and access codes. Reads create no links or room codes. plan_gate.status reports whether publishing is clear, blocked, or unresolved. Pending translation text may be a master-locale placeholder.',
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
		// names its own identifier field `survey_id`.
		name: 'Get Stats',
		value: 'getStats',
		action: 'Get survey statistics',
		description:
			'Retrieve views (view_count, one per visit that opened the survey, following only the date range), started and completed responses, completion rate, completion time and drop-off, and for a quiz its score figures',
		routing: {
			request: { method: 'GET', url: '=/surveys/{{$parameter.surveyId}}/responses/stats' },
			output: unwrapData,
		},
	},
	{
		name: 'Move to Folder',
		value: 'moveToFolder',
		action: 'Move a survey to a folder',
		description:
			'File a survey personally or contribute an owned survey to a shared folder. Shared contributions grant members access. Removing shared contents can end folder access.',
		routing: {
			request: { method: 'PATCH', url: '=/surveys/{{$parameter.surveyId}}/folder' },
			// Validate the destination before setIdempotencyKey, like Create.
			send: { preSend: [setMoveDestinationIntoBody, setIdempotencyKey] },
			output: unwrapData,
		},
	},
	{
		name: 'Publish',
		value: 'publish',
		action: 'Publish survey',
		description:
			'Publish the working draft and return the public survey URL. Leaving live poll mode ends the active session or rehearsal. The operation fails with plan_features_exceeded when plan_gate is blocked; inspect Get first to handle that branch before publishing.',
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
		// No confirmation toggle. None of the irreversible operations in
		// this node has one any more: an automation runs unattended, and
		// the person who builds one answers for what it deletes. The
		// description says what is lost, and n8n's own answer for a risky
		// tool call is the externally composed Human in the loop tool,
		// which a workflow author can put in front of this node.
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
		description:
			'Take a survey offline and move it back to draft; ends any active live session or rehearsal status',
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
		description: 'Update the working draft; run windows and results/presentation sharing apply immediately in either edit mode. Results/presentation require owner access and responses scope.',
		routing: {
			request: { method: 'PATCH', url: '=/surveys/{{$parameter.surveyId}}' },
			send: { preSend: [buildUpdateIntoBody, setIdempotencyKey] },
			output: unwrapData,
		},
	},
];

export const surveyOperations: INodeProperties[] = [
	{
		displayName: 'Operation',
		name: 'operation',
		type: 'options',
		noDataExpression: true,
		default: 'getAll',
		displayOptions: { show: { resource: ['survey'] } },
		options: surveyOperationOptions,
	},
];

export const surveyFields: INodeProperties[] = [
	...surveyModeFields,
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
					'changeMode',
					'delete',
					'duplicate',
					'get',
					'getStats',
					'moveToFolder',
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
		displayOptions: show(['getAll']),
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
		displayOptions: show(['getAll']),
		options: [
			{
				displayName: 'Folder Name or ID',
				name: 'folderId',
				type: 'options',
				typeOptions: { loadOptionsMethod: 'getFolderFilters' },
				default: '',
				routing: {
					send: { type: 'query', property: 'folder_id', value: '={{ $value || undefined }}' },
				},
				description:
					'Only surveys in this folder of yours, or with "Unfiled Surveys" only those in no folder. Choose from the list, or specify an ID using an <a href="https://docs.n8n.io/code/expressions/">expression</a>.',
			},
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
			{
				displayName: 'Survey Mode',
				name: 'surveyMode',
				type: 'options',
				options: [
					{ name: 'Survey', value: 'survey' },
					{ name: 'Quiz', value: 'quiz' },
					{ name: 'Live Poll', value: 'live' },
				],
				default: 'survey',
				routing: { send: { type: 'query', property: 'survey_mode' } },
				description: 'Only surveys whose working draft is in this survey mode',
			},
		],
	},

	/* -------------------------------------------------------------------- */
	/*                            survey:getStats                           */
	/* -------------------------------------------------------------------- */
	{
		displayName: 'Options',
		name: 'options',
		type: 'collection',
		placeholder: 'Add option',
		default: {},
		displayOptions: show(['getStats']),
		options: analyticsOptions('getStats'),
	},
	{
		// A GET, so the rows travel on the query string as one JSON array. The
		// field carries the preSend, keeping the read itself free of any.
		...answerFiltersField(
			show(['getStats']),
			'Count only responses that answered particular questions in particular ways, or answered or skipped them. Filters combine. At most 200 rows.',
		),
		routing: { send: { preSend: [setAnswerFiltersIntoQuery] } },
	},
	responseFiltersField(show(['getStats']), 'query'),

	/* -------------------------------------------------------------------- */
	/*                          survey:moveToFolder                         */
	/* -------------------------------------------------------------------- */
	{
		displayName: 'Destination',
		name: 'moveDestination',
		type: 'options',
		default: 'folder',
		options: [
			{
				name: 'Existing Folder',
				value: 'folder',
				description: 'One of your folders, chosen from the list',
			},
			{
				name: 'Folder by Name',
				value: 'name',
				description: 'One of your folders, named. It can be created when missing.',
			},
			{
				name: 'Top Level',
				value: 'top',
				description: 'Out of every folder',
			},
		],
		displayOptions: show(['moveToFolder']),
		description: 'Where the survey goes',
	},
	{
		displayName: 'Folder Name or ID',
		name: 'folderId',
		type: 'options',
		typeOptions: { loadOptionsMethod: 'getFolders' },
		default: '',
		required: true,
		displayOptions: {
			show: { resource: ['survey'], operation: ['moveToFolder'], moveDestination: ['folder'] },
		},
		description:
			'The folder to file the survey in. Choose from the list, or specify an ID using an <a href="https://docs.n8n.io/code/expressions/">expression</a>.',
	},
	{
		displayName: 'Folder Name',
		name: 'folderName',
		type: 'string',
		default: '',
		required: true,
		placeholder: 'e.g. Customer feedback',
		displayOptions: {
			show: { resource: ['survey'], operation: ['moveToFolder'], moveDestination: ['name'] },
		},
		description: 'The name of one of your folders. Case does not matter.',
	},
	{
		displayName: 'Create If Missing',
		name: 'createIfMissing',
		type: 'boolean',
		default: false,
		displayOptions: {
			show: { resource: ['survey'], operation: ['moveToFolder'], moveDestination: ['name'] },
		},
		description:
			'Whether to create the folder when you have none of that name. Off, a missing folder fails the step.',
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
				description: 'Let empirio.ai generate the content from a prompt',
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
	...surveyCreateFields,
	...surveyUpdateFields,
	{
		displayName: 'Idempotency Key',
		name: 'idempotencyKey',
		// The contract's `idempotency_key`, without an editor control: a stored value
		// (imported workflow, `$fromAI`) is sent, otherwise one is derived. See Idempotency.ts.
		type: 'hidden',
		default: '',
		displayOptions: show([
			'changeMode',
			'create',
			'delete',
			'duplicate',
			'moveToFolder',
			'publish',
			'revertDraft',
			'unpublish',
			'update',
		]),
	},
];
