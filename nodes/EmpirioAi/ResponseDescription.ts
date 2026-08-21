import type { INodeProperties } from 'n8n-workflow';

import {
	requireDeleteAllConfirmation,
	setDeleteRowNumbers,
	setIdempotencyKey,
} from './GenericFunctions';
import { getOffsetPaginator } from './Pagination';
import { surveyLocator } from './SurveyLocator';



/** Every successful REST v1 payload sits under `data`. */
const unwrapData: NonNullable<INodeProperties['routing']>['output'] = {
	postReceive: [{ type: 'rootProperty', properties: { property: 'data' } }],
};

export const responseOperations: INodeProperties[] = [
	{
		displayName: 'Operation',
		name: 'operation',
		type: 'options',
		noDataExpression: true,
		default: 'getAll',
		displayOptions: { show: { resource: ['response'] } },
		options: [
			{
				name: 'Delete',
				value: 'delete',
				action: 'Delete responses',
				description:
					'Permanently delete selected responses, or every response of a survey. This cannot be undone.',
				routing: {
					request: {
						method: 'DELETE',
						url: '=/surveys/{{$parameter.surveyId}}/responses',
					},
					send: {
						preSend: [requireDeleteAllConfirmation, setDeleteRowNumbers, setIdempotencyKey],
					},
					output: unwrapData,
				},
			},
			{
				name: 'Export',
				value: 'export',
				action: 'Export responses',
				description: 'Export responses or charts and return a temporary download URL',
				routing: {
					request: {
						method: 'POST',
						url: '=/surveys/{{$parameter.surveyId}}/responses/export/{{$parameter.exportType}}',
					},
					send: { preSend: [setIdempotencyKey] },
					output: unwrapData,
				},
			},
			{
				name: 'Get Aggregates',
				value: 'getAggregates',
				action: 'Get response aggregates',
				description: 'Retrieve per-question answer counts and percentages',
				routing: {
					request: {
						method: 'GET',
						url: '=/surveys/{{$parameter.surveyId}}/responses/aggregates',
					},
					output: {
						postReceive: [{ type: 'rootProperty', properties: { property: 'data.aggregates' } }],
					},
				},
			},
			{
				name: 'Get Crosstab',
				value: 'getCrosstab',
				action: 'Get response crosstab',
				description: 'Cross-tabulate the answers of two questions',
				routing: {
					request: {
						method: 'GET',
						url: '=/surveys/{{$parameter.surveyId}}/responses/crosstab',
					},
					output: {
						postReceive: [{ type: 'rootProperty', properties: { property: 'data.crosstab' } }],
					},
				},
			},
			{
				name: 'Get Many',
				value: 'getAll',
				action: 'Get many responses',
				description: 'Retrieve a list of participations with their answers',
				routing: {
					request: { method: 'GET', url: '=/surveys/{{$parameter.surveyId}}/responses' },
					send: { paginate: true },
					operations: {
						pagination: getOffsetPaginator({ itemsProperty: 'responses', pageSize: 1000 }),
					},
				},
			},
		],
	},
];

export const responseFields: INodeProperties[] = [
	{
		...surveyLocator,
		displayOptions: { show: { resource: ['response'] } },
		description: 'The survey whose responses to work with',
	},

	/* -------------------------------------------------------------------- */
	/*                            response:delete                           */
	/* -------------------------------------------------------------------- */
	{
		displayName: 'Delete Mode',
		name: 'deleteMode',
		type: 'options',
		options: [
			{
				name: 'Selected Rows',
				value: 'rows',
				description: 'Delete only the responses you list by row number',
			},
			{
				name: 'All Responses',
				value: 'all',
				description: 'Delete every response of the survey',
			},
		],
		default: 'rows',
		displayOptions: { show: { resource: ['response'], operation: ['delete'] } },
		routing: { send: { type: 'body', property: 'mode' } },
		description: 'Which responses to delete',
	},
	{
		displayName: 'Row Numbers',
		name: 'rowNumbers',
		type: 'string',
		default: '',
		required: true,
		placeholder: 'e.g. 3, 7, 12',
		displayOptions: {
			show: { resource: ['response'], operation: ['delete'], deleteMode: ['rows'] },
		},
		description:
			'The `row_no` values of the responses to delete, separated by commas. Get Many returns them. Ranks count from 1, newest first, and a maximum of 1000 fit in one request. Deleted rows come back under `unresolved_row_numbers` when a number matches nothing.',
	},
	{
		displayName: 'Confirm Delete All',
		name: 'confirmDeleteAll',
		type: 'boolean',
		default: false,
		// `noDataExpression` is what keeps this a literal decision. n8n only offers a
		// parameter to an AI agent when the author has opted it in, and the
		// "let the model define this parameter" affordance is suppressed for
		// parameters that disallow expressions — so the toggle cannot be delegated.
		noDataExpression: true,
		displayOptions: {
			show: { resource: ['response'], operation: ['delete'], deleteMode: ['all'] },
		},
		description:
			'Whether to allow deleting every response of this survey. The request is refused while this is off, and the value cannot be supplied by an expression or by an AI agent. There is no undo.',
	},
	{
		displayName: 'Options',
		name: 'deleteOptions',
		type: 'collection',
		placeholder: 'Add option',
		default: {},
		displayOptions: {
			show: { resource: ['response'], operation: ['delete'], deleteMode: ['all'] },
		},
		options: [
			{
				displayName: 'Date From',
				name: 'dateFrom',
				type: 'dateTime',
				default: '',
				routing: { send: { type: 'body', property: 'date_from' } },
				description: 'Only delete responses submitted at or after this moment',
			},
			{
				displayName: 'Date To',
				name: 'dateTo',
				type: 'dateTime',
				default: '',
				routing: { send: { type: 'body', property: 'date_to' } },
				description: 'Only delete responses submitted at or before this moment',
			},
			{
				displayName: 'Include Incomplete Participations',
				name: 'includeIncompleteParticipations',
				type: 'boolean',
				default: false,
				routing: { send: { type: 'body', property: 'include_incomplete_participations' } },
				description:
					'Whether to also delete participations that were started but never submitted',
			},
		],
	},

	/* -------------------------------------------------------------------- */
	/*                            response:getAll                           */
	/* -------------------------------------------------------------------- */
	{
		displayName: 'Return All',
		name: 'returnAll',
		type: 'boolean',
		default: false,
		displayOptions: { show: { resource: ['response'], operation: ['getAll'] } },
		description: 'Whether to return all results or only up to a given limit',
	},
	{
		displayName: 'Limit',
		name: 'limit',
		type: 'number',
		default: 50,
		typeOptions: { minValue: 1 },
		displayOptions: {
			show: { resource: ['response'], operation: ['getAll'], returnAll: [false] },
		},
		routing: { send: { type: 'query', property: 'limit' } },
		description: 'Max number of results to return',
	},
	{
		displayName: 'Options',
		name: 'options',
		type: 'collection',
		placeholder: 'Add option',
		default: {},
		displayOptions: { show: { resource: ['response'], operation: ['getAll'] } },
		options: [
			{
				displayName: 'Date From',
				name: 'dateFrom',
				type: 'dateTime',
				default: '',
				routing: { send: { type: 'query', property: 'date_from' } },
				description: 'Only return responses submitted at or after this moment',
			},
			{
				displayName: 'Date To',
				name: 'dateTo',
				type: 'dateTime',
				default: '',
				routing: { send: { type: 'query', property: 'date_to' } },
				description: 'Only return responses submitted at or before this moment',
			},
			{
				displayName: 'Include Incomplete Participations',
				name: 'includeIncompleteParticipations',
				type: 'boolean',
				default: false,
				routing: {
					send: { type: 'query', property: 'include_incomplete_participations' },
				},
				description:
					'Whether to include participations that were started but never submitted',
			},
			{
				displayName: 'Order',
				name: 'order',
				type: 'options',
				options: [
					{ name: 'Ascending', value: 'asc' },
					{ name: 'Descending', value: 'desc' },
				],
				default: 'desc',
				routing: { send: { type: 'query', property: 'order' } },
				description: 'Sort direction of the returned responses',
			},
			{
				displayName: 'Since',
				name: 'since',
				type: 'dateTime',
				default: '',
				routing: { send: { type: 'query', property: 'since' } },
				description:
					'Only return responses submitted strictly after this moment. Use it to poll for new responses.',
			},
		],
	},

	/* -------------------------------------------------------------------- */
	/*                        response:getAggregates                        */
	/* -------------------------------------------------------------------- */
	{
		displayName: 'Options',
		name: 'options',
		type: 'collection',
		placeholder: 'Add option',
		default: {},
		displayOptions: { show: { resource: ['response'], operation: ['getAggregates'] } },
		options: [
			{
				displayName: 'Question Names or IDs',
				name: 'questionIds',
				type: 'multiOptions',
				typeOptions: { loadOptionsDependsOn: ['surveyId'], loadOptionsMethod: 'getQuestions' },
				default: [],
				routing: { send: { type: 'query', property: 'question_ids' } },
				description: 'Restrict the aggregates to these questions. Choose from the list, or specify IDs using an <a href="https://docs.n8n.io/code/expressions/">expression</a>.',
			},
		],
	},

	/* -------------------------------------------------------------------- */
	/*                         response:getCrosstab                         */
	/* -------------------------------------------------------------------- */
	{
		displayName: 'Row Question Name or ID',
		name: 'questionX',
		type: 'options',
		typeOptions: { loadOptionsDependsOn: ['surveyId'], loadOptionsMethod: 'getQuestions' },
		default: '',
		required: true,
		displayOptions: { show: { resource: ['response'], operation: ['getCrosstab'] } },
		routing: { send: { type: 'query', property: 'question_x' } },
		description: 'Question whose answers form the rows. Choose from the list, or specify an ID using an <a href="https://docs.n8n.io/code/expressions/">expression</a>.',
	},
	{
		displayName: 'Column Question Name or ID',
		name: 'questionY',
		type: 'options',
		typeOptions: { loadOptionsDependsOn: ['surveyId'], loadOptionsMethod: 'getQuestions' },
		default: '',
		required: true,
		displayOptions: { show: { resource: ['response'], operation: ['getCrosstab'] } },
		routing: { send: { type: 'query', property: 'question_y' } },
		description: 'Question whose answers form the columns. Choose from the list, or specify an ID using an <a href="https://docs.n8n.io/code/expressions/">expression</a>.',
	},

	/* -------------------------------------------------------------------- */
	/*                            response:export                           */
	/* -------------------------------------------------------------------- */
	{
		displayName: 'Export Type',
		name: 'exportType',
		type: 'options',
		options: [
			{ name: 'Charts', value: 'charts', description: 'Aggregate charts of the survey results' },
			{ name: 'Responses', value: 'responses', description: 'The raw participation data' },
		],
		default: 'responses',
		displayOptions: { show: { resource: ['response'], operation: ['export'] } },
		description: 'What to export',
	},
	{
		displayName: 'Format',
		name: 'responseFormat',
		type: 'options',
		options: [
			{ name: 'CSV', value: 'csv' },
			{ name: 'JSON', value: 'json' },
			{ name: 'SPSS', value: 'spss' },
			{ name: 'XLSX', value: 'xlsx' },
		],
		default: 'csv',
		displayOptions: {
			show: { resource: ['response'], operation: ['export'], exportType: ['responses'] },
		},
		routing: { send: { type: 'body', property: 'format' } },
		description: 'File format of the exported responses',
	},
	{
		displayName: 'Format',
		name: 'chartFormat',
		type: 'options',
		options: [
			{ name: 'Chart JSON', value: 'chart_json', description: 'Structured chart data, returned inline' },
			{ name: 'DOCX', value: 'docx' },
			{ name: 'PDF', value: 'pdf' },
			{ name: 'PowerPoint (Editable)', value: 'pptx' },
			{ name: 'PowerPoint (Images)', value: 'pptx_images' },
			{ name: 'ZIP of Images', value: 'zip_images' },
		],
		default: 'pptx',
		displayOptions: {
			show: { resource: ['response'], operation: ['export'], exportType: ['charts'] },
		},
		routing: { send: { type: 'body', property: 'format' } },
		description: 'File format of the exported charts',
	},
	{
		displayName: 'Options',
		name: 'options',
		type: 'collection',
		placeholder: 'Add option',
		default: {},
		displayOptions: { show: { resource: ['response'], operation: ['export'] } },
		options: [
			{
				displayName: 'Date From',
				name: 'dateFrom',
				type: 'dateTime',
				default: '',
				routing: { send: { type: 'body', property: 'date_from' } },
				description: 'Only export responses submitted at or after this moment',
			},
			{
				displayName: 'Date To',
				name: 'dateTo',
				type: 'dateTime',
				default: '',
				routing: { send: { type: 'body', property: 'date_to' } },
				description: 'Only export responses submitted at or before this moment',
			},
			{
				displayName: 'Include Incomplete Participations',
				name: 'includeIncompleteParticipations',
				type: 'boolean',
				default: false,
				routing: {
					send: { type: 'body', property: 'include_incomplete_participations' },
				},
				description:
					'Whether to include participations that were started but never submitted',
			},
			{
				displayName: 'Time Zone',
				name: 'timeZone',
				type: 'string',
				default: '',
				placeholder: 'e.g. Europe/Berlin',
				routing: { send: { type: 'body', property: 'time_zone' } },
				description: 'IANA time zone used for the exported date and time fields',
			},
		],
	},
	{
		displayName: 'Idempotency Key',
		name: 'idempotencyKey',
		type: 'string',
		default: '',
		displayOptions: { show: { resource: ['response'], operation: ['export', 'delete'] } },
		placeholder: 'e.g. weekly-export-2026-08-16',
		description: 'Key that deduplicates repeated writes for 24 hours. Leave empty to send a fresh random key with every request. See the <a href="https://docs.n8n.io/code/expressions/">expression docs</a> to derive one from the input item.',
	},
];
