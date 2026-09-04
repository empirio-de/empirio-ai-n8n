import type { INodeProperties } from 'n8n-workflow';

import {
	flattenAggregatesEnvelope,
	parseJsonIntoBody,
	rejectAscendingWithIncomplete,
	requireDeleteAllConfirmation,
	requireFormatOfThisExport,
	requireSurveyId,
	setDeleteResponseIds,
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
						preSend: [
							requireDeleteAllConfirmation,
							setDeleteResponseIds,
							setDeleteRowNumbers,
							setIdempotencyKey,
						],
					},
					output: unwrapData,
				},
			},
			{
				name: 'Export Charts',
				value: 'exportCharts',
				action: 'Export charts',
				description:
					'Render response charts. Chart JSON is returned inline and keeps complete configured option and bounded-scale axes, including unused values with count 0; other formats return a temporary download URL.',
				routing: {
					request: {
						method: 'POST',
						url: '=/surveys/{{$parameter.surveyId}}/responses/export/charts',
					},
					send: { preSend: [requireFormatOfThisExport, setIdempotencyKey] },
					output: unwrapData,
				},
			},
			{
				name: 'Export Responses',
				value: 'exportResponses',
				action: 'Export responses',
				description: 'Export the raw participation data and return a temporary download URL',
				routing: {
					request: {
						method: 'POST',
						url: '=/surveys/{{$parameter.surveyId}}/responses/export/responses',
					},
					send: { preSend: [requireFormatOfThisExport, setIdempotencyKey] },
					output: unwrapData,
				},
			},
			{
				name: 'Get Aggregates',
				value: 'getAggregates',
				action: 'Get response aggregates',
				description:
					'Retrieve sparse per-question answer buckets, omitting zero-count values. Percentages use respondents, so multi-select percentages can exceed 100%; totalSelections reports selections.',
				routing: {
					request: {
						method: 'GET',
						url: '=/surveys/{{$parameter.surveyId}}/responses/aggregates',
					},
					// Unwrapped only to the envelope root, then flattened. The payload
					// carries `unresolved_question_ids` next to `aggregates`, and that is
					// the field the contract tells callers to check before reading a
					// missing question as "no answers" \u2014 a `data.aggregates` root dropped
					// it silently. See `flattenAggregatesEnvelope`.
					output: {
						postReceive: [
							{ type: 'rootProperty', properties: { property: 'data' } },
							flattenAggregatesEnvelope,
						],
					},
				},
			},
			{
				name: 'Get Crosstab',
				value: 'getCrosstab',
				action: 'Get response crosstab',
				description: 'Cross-tabulate the answers of two non-matrix questions',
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
					send: { paginate: true, preSend: [rejectAscendingWithIncomplete] },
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
		// See the same block in SurveyDescription: attached to this copy of the
		// locator rather than to the shared object the trigger node also uses.
		routing: { send: { preSend: [requireSurveyId] } },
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
				name: 'Response IDs',
				value: 'ids',
				description:
					'Delete the responses you name by their `response_id`. The default, and the one to keep: an ID names one participation for its whole life, so the same request always removes the same responses and is safe to retry.',
			},
			{
				name: 'Selected Rows',
				value: 'rows',
				description:
					'Delete only the responses you list by row number — an opt-in, with a hazard attached. A row number is a rank inside the set the filters select at the moment of the call, so it moves both when a response arrives and when the filters differ from the ones the numbers were read under, and the delete answers `200` either way. Fine for a one-off clean-up you are watching; anything a workflow runs unattended belongs in "Response IDs".',
			},
			{
				name: 'All Responses',
				value: 'all',
				description: 'Delete every response of the survey',
			},
		],
		// `ids` is the default because it is the only selector that cannot
		// delete a participation the workflow never named. A row number is a rank
		// over the *filtered* set, so a `Get Many (filtered)` \u2192
		// `Delete (Selected Rows)` pair removes somebody else whenever the two
		// nodes' filters differ \u2014 measured twice, once destroying a response the
		// workflow had never listed, both times answered
		// `200 {"deleted_count":1,"unresolved_row_numbers":[]}`. No guard can
		// catch it: from inside the node that pair is byte-identical to a correct
		// unfiltered/unfiltered one, so refusing it would refuse correct
		// workflows on the one irreversible operation in the package.
		default: 'ids',
		// Same reasoning as "Confirm Delete All" below, one field earlier, and the
		// same limit: this keeps the mode from being computed in the editor, not
		// from being offered to a model. An expression stored here used to reach
		// the wire past both safeguards; `readDeleteMode` is what refuses it now.
		noDataExpression: true,
		displayOptions: { show: { resource: ['response'], operation: ['delete'] } },
		routing: { send: { type: 'body', property: 'mode' } },
		description:
			'How to name the responses to delete. "Response IDs" is the default and the one to keep: a `response_id` names one participation for its whole life, so a delete that is retried removes the same responses again and nothing else \u2014 an ID whose response is already gone is reported back rather than skipped past. A row number is a rank resolved against the responses the filters select at the moment of the call, so a response arriving between your Get Many and your delete shifts every rank by one, and a filter that differs from the one the numbers were read under renumbers the whole list \u2014 "row 1" is then somebody else in both cases, deleted with a `200`.',
	},
	{
		displayName: 'Response IDs',
		name: 'responseIds',
		type: 'string',
		default: '',
		required: true,
		placeholder: 'e.g. resp_wjTx0wZNwvjATA2vqQHpuA, part_jSh1yYC83FWbZ5by4cz4bg',
		displayOptions: {
			show: { resource: ['response'], operation: ['delete'], deleteMode: ['ids'] },
		},
		description:
			'The `response_id` values of the responses to delete, separated by commas. The trigger emits one on every delivery, and so does every row of Get Many, so a trigger can hand this field its value directly. A maximum of 1000 fit in one request. IDs that name no response in this survey come back under `unresolved_response_ids` and the rest are still deleted; IDs whose response was already deleted come back under `already_deleted_response_ids`, and a re-run in which every ID was already gone answers `deleted_count: 0`, which is what makes this the selector that is safe to retry.',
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
			'The `row_no` values of the responses to delete, separated by commas. Get Many returns them. Ranks count from 1, newest first, and a maximum of 1000 fit in one request. Rows that match nothing come back under `unresolved_row_numbers`. A rank is a position inside a *filtered* set and it is resolved when the delete runs, not when you read it: set the Filters below to the ones the Get Many that produced these numbers used, or its "row 1" and this node\u2019s "row 1" are two different participations and the delete reports success anyway. All three change what a rank names \u2014 there is no safe one to leave off \u2014 while sort order does not affect ranks at all. A response submitted in between shifts every rank as well, so a retry of this request deletes different responses. When the numbers come from a previous node, switch Delete Mode back to "Response IDs" — where the node starts, and where an unattended workflow belongs: the same Get Many row carries a `response_id`, and an ID means the same participation under every filter.',
	},
	{
		// A rank is only meaningful together with the set it was read from, and
		// that set is chosen on a *different* node. Nothing in n8n lets one node
		// read another's parameters, so the node cannot check the two agree \u2014
		// which is why the requirement is stated where it can still be acted on.
		//
		// It sits outside the collection below deliberately. A collection shows
		// nothing at all until its "Add filter" button is pressed, and the
		// workflow that deletes the wrong participation is exactly the one whose
		// author never pressed it: a filtered Get Many feeding an unfiltered
		// delete answers `200 deleted_count: 1` and removes a response that was
		// never in the list.
		//
		// Since `ids` became the default, reading this notice at all takes a
		// deliberate switch away from it. That is the other half of the same
		// answer: the mode that needs a warning is no longer the mode an author
		// lands on without choosing it.
		displayName:
			'A row number is a rank <b>inside the filtered set</b>. If these numbers come from a Get Many that had <b>Date From</b>, <b>Date To</b> or <b>Include Incomplete Participations</b> set, repeat every one of those values under Filters below: all three change what a rank names, so without them the rank means a different participation here than it did there and the delete still reports success. (Order is the one Get Many setting that does not affect ranks.) You chose this mode over the node&apos;s own default: numbers taken from a previous node are safer sent as Delete Mode "Response IDs", where the node started, because every Get Many row carries a <code>response_id</code> beside its <code>row_no</code> and an ID needs no filters to keep its meaning.',
		name: 'rowNumbersFilterNotice',
		type: 'notice',
		default: '',
		displayOptions: {
			show: { resource: ['response'], operation: ['delete'], deleteMode: ['rows'] },
		},
	},
	{
		// These three narrow the ranked view the row numbers are resolved
		// against, so `rows` is the only mode that has a use for them: the API
		// forwards them on that path alone, an id names its participation
		// whatever a filter would have said, and `mode: "all"` has no selection
		// to narrow and refuses every one of them with a 400 \u2014 including
		// "Include Incomplete Participations" left switched *off*, because a
		// collection entry the author adds is sent at its own default. They were
		// offered under `all` until this release, which is where they could only
		// ever fail, and withheld from `rows`, which is where correctness needs
		// them.
		//
		// All three descriptions say the same thing about mismatch, on purpose.
		// An earlier version ranked them and certified Date From as the one that
		// could not renumber, reasoning that ranks count newest-first so trimming
		// the old end preserves them. That is true of the submitted responses and
		// false of the list: incomplete participations rank *after* every
		// response (`user-data/index.ts`, `pageRows = [...responseRows,
		// ...progressRows]`), so their rank counts the responses in front of
		// them, and Date From changes that count. Measured on six responses and
		// two incomplete participations: a Date From moved both incomplete rows
		// from 7/8 to 3/4, and a delete that repeated Include Incomplete
		// Participations but not the Date From answered
		// `200 {"deleted_count":1,"unresolved_row_numbers":[]}` while destroying
		// the response at row 3 of the *unfiltered* list — one the workflow had
		// never listed. A carve-out on an irreversible operation has to be right
		// about every list the filter can produce, not just the common one, so
		// there is no carve-out here.
		displayName: 'Filters',
		name: 'deleteOptions',
		type: 'collection',
		placeholder: 'Add filter',
		default: {},
		displayOptions: {
			show: { resource: ['response'], operation: ['delete'], deleteMode: ['rows'] },
		},
		options: [
			{
				displayName: 'Date From',
				name: 'dateFrom',
				type: 'dateTime',
				default: '',
				routing: { send: { type: 'body', property: 'date_from' } },
				description:
					'Rank the row numbers within the responses submitted at or after this moment. Set it to the Date From of the Get Many the numbers came from: leaving it off is not the harmless overshoot it looks like. Incomplete participations rank after every response, so their rank counts how many responses are in front of them, and this filter changes that count — measured, with Include Incomplete Participations on, moving two of them from rows 7 and 8 to rows 3 and 4. A delete that repeats Include Incomplete Participations but not this filter then resolves "row 3" against the longer list and answers `200 deleted_count: 1` on a response that was never in yours.',
			},
			{
				displayName: 'Date To',
				name: 'dateTo',
				type: 'dateTime',
				default: '',
				routing: { send: { type: 'body', property: 'date_to' } },
				description:
					'Rank the row numbers within the responses submitted at or before this moment. Set it to the Date To of the Get Many the numbers came from: ranks count newest-first, so trimming the new end moves every row up and renumbers the whole list. Leave it empty here against a Date To there and "row 1" is the newest response in the survey rather than the newest one you listed, deleted with a `200`.',
			},
			{
				displayName: 'Include Incomplete Participations',
				name: 'includeIncompleteParticipations',
				type: 'boolean',
				default: false,
				routing: { send: { type: 'body', property: 'include_incomplete_participations' } },
				description:
					'Whether participations that were started but never submitted are ranked alongside the submitted ones. They cannot be deleted by row number at all: a rank here only ever resolves to a submitted response, so a `part_…` row read off a list has to go through Delete Mode "Response IDs" — measured, `400` by rank and `200` by ID. What this switch changes is the list the ranks are counted in, so set it to the Include Incomplete Participations of the Get Many the numbers came from: the extra rows are appended after every response, and a rank that named one of them in your list names a submitted response here, deleted with a `200`.',
			},
		],
	},
	{
		displayName: 'Confirm Delete All',
		name: 'confirmDeleteAll',
		type: 'boolean',
		default: false,
		// `noDataExpression` removes the expression editor from this field, and
		// with it the "let the model define this parameter" affordance the editor
		// offers alongside it. What it does **not** do is stop an AI agent: a
		// workflow whose stored parameter already holds `={{ $fromAI(...) }}` is
		// still published to the model with `confirmDeleteAll` in its tool schema,
		// and a `tools/call` supplying `true` was measured putting a real
		// delete-all on the wire. The runtime guard is the safeguard; this only
		// keeps the toggle from being *computed*, for which there is no legitimate
		// reason.
		//
		// It also earns its place by failing loudly: because n8n hands a parameter
		// that disallows expressions back unevaluated, a stored expression arrives
		// as literal text — which `requireDeleteAllConfirmation` now refuses by
		// name instead of reading for truthiness.
		noDataExpression: true,
		displayOptions: {
			show: { resource: ['response'], operation: ['delete'], deleteMode: ['all'] },
		},
		description:
			'Whether to allow deleting every response of this survey. There is no undo. The request is refused unless this is switched on in the node — only a real `true` allows it, and anything else, including an expression, is refused by name. Note that a workflow can still hand this parameter to an AI agent; see the README.',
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
					'Whether to include participations that were started but never submitted. Cannot be combined with Order "Ascending".',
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
				description:
					'Sort direction of the returned responses. "Ascending" cannot be combined with Include Incomplete Participations — the API refuses that pair. Row numbers stay newest-first under either order.',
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
				description:
					'Restrict the aggregates to these questions. An ID that matches no question in the **published** survey \u2014 a typo, or a question that exists only in the working draft \u2014 comes back on the item under `unresolved_question_ids` instead of producing a bucket, so check that field before reading an absent question as "no answers". Choose from the list, or specify IDs using an <a href="https://docs.n8n.io/code/expressions/">expression</a>.',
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
		description:
			'Non-matrix question whose answers form the rows. Choose from the list, or specify an ID using an <a href="https://docs.n8n.io/code/expressions/">expression</a>.',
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
		description:
			'Non-matrix question whose answers form the columns. Choose from the list, or specify an ID using an <a href="https://docs.n8n.io/code/expressions/">expression</a>.',
	},

	/* -------------------------------------------------------------------- */
	/*                 response:exportCharts / response:exportResponses      */
	/* -------------------------------------------------------------------- */
	{
		displayName: 'Format',
		// `format`, like REST, MCP and Make. It was `responseFormat` only because
		// one operation carried both exports and two parameters cannot share a
		// name. The body key was always `format` (see the routing below), so the
		// cost fell on whoever writes the node's parameters by name rather than
		// clicking them: an agent composing workflow JSON, a template, a copied
		// snippet. Setting `format` stored an unknown key and the node used its
		// default — measured as eight of ten export formats silently falling
		// back in one run.
		name: 'format',
		type: 'options',
		options: [
			{ name: 'CSV', value: 'csv' },
			{ name: 'JSON', value: 'json' },
			{ name: 'SPSS', value: 'spss' },
			{ name: 'XLSX', value: 'xlsx' },
		],
		default: 'csv',
		displayOptions: {
			show: { resource: ['response'], operation: ['exportResponses'] },
		},
		routing: { send: { type: 'body', property: 'format' } },
		description: 'File format of the exported responses',
	},
	{
		displayName: 'Format',
		name: 'format',
		type: 'options',
		options: [
			{
				name: 'Chart JSON',
				value: 'chart_json',
				description: 'Structured chart data, returned inline',
			},
			{ name: 'DOCX', value: 'docx', description: 'Word document, rendered in the background' },
			{ name: 'PDF', value: 'pdf', description: 'Landscape A4 PDF, rendered in the background' },
			{
				name: 'PowerPoint (Editable)',
				value: 'pptx',
				description: 'Native editable slides, answered by the export request itself',
			},
			{
				name: 'PowerPoint (Images)',
				value: 'pptx_images',
				description: 'Slides of rendered images, rendered in the background',
			},
			{
				name: 'ZIP of Images',
				value: 'zip_images',
				description: 'One PNG per chart, rendered in the background',
			},
		],
		default: 'pptx',
		displayOptions: {
			show: { resource: ['response'], operation: ['exportCharts'] },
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
		displayOptions: {
			show: { resource: ['response'], operation: ['exportCharts', 'exportResponses'] },
		},
		options: [
			{
				displayName: 'Answer Filters',
				name: 'answerFilters',
				type: 'json',
				default: '',
				placeholder: '[{ "question_id": "q-…", "answer": "opt_…" }]',
				routing: {
					send: {
						preSend: [
							parseJsonIntoBody(
								'options.answerFilters',
								'answer_filters',
								'Answer Filters',
								'array',
							),
						],
					},
				},
				description:
					'Restrict the export to responses that answered particular questions in particular ways \u2014 the same filters the results view offers, and the only way to export a segment. Each entry is `{ "question_id": …, "answer": … }`, and only those two keys; `answer` is a single value or an array, matching the question type. Take question IDs from Survey: Get under `published.questions` and option IDs from Response: Get Aggregates, whose buckets carry `optionId`. At most 100 entries. An empty list asks for no filtering and is refused rather than sent \u2014 remove the field to export everything.',
			},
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
				description: 'Whether to include participations that were started but never submitted',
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
		displayOptions: {
			show: { resource: ['response'], operation: ['delete', 'exportCharts', 'exportResponses'] },
		},
		placeholder: 'e.g. weekly-export-2026-08-16',
		description:
			'Key that deduplicates repeated writes for 24 hours. The key is tied to the data sent with it, so reusing one after changing any field fails instead of writing. Leave empty to have the node derive one from the execution, which makes every attempt of a retried write count once while a re-run counts again. See the <a href="https://docs.n8n.io/code/expressions/">expression docs</a> to derive one from the input item.',
	},
];
