import type { INodeProperties } from 'n8n-workflow';

/**
 * Survey Update's rule rows. Source selection keeps URL literals separate from
 * question answer identifiers; presence comparisons need no compared values.
 */

export const logicRuleFields: INodeProperties[] = [
	{
		displayName:
			'Branching needs a plan that includes it. A survey that exceeds its plan is written without complaint and then <b>refuses to publish</b> — check <code>plan_gate</code> on Survey → Get if a publish comes back with <code>plan_features_exceeded</code>.',
		name: 'logicRulePlanNotice',
		type: 'notice',
		default: '',
		displayOptions: { show: { resource: ['logicRule'] } },
	},
	/**
	 * What a delete costs, on screen while the node is configured. n8n shows an
	 * operation's own description only while the Operation dropdown is open, and
	 * this is the delete where the cost is least visible afterwards: nothing
	 * disappears from the survey the author is looking at.
	 */
	{
		displayName:
			'Deleting a rule changes what respondents see: every question it was hiding becomes visible to everyone, and respondents stop skipping where it sent them. Nothing disappears from the survey itself, so this is <b>not</b> undone by looking at it. No call this node can make brings the rule back.',
		name: 'deleteLogicRuleNotice',
		type: 'notice',
		default: '',
		displayOptions: { show: { resource: ['logicRule'], operation: ['delete'] } },
	},

	/* -------------------------------------------------------------------- */
	/*                              add row                                 */
	/* -------------------------------------------------------------------- */
	{
		displayName: 'Source',
		name: 'sourceType',
		type: 'options',
		default: 'question',
		options: [
			{ name: 'Question Answer', value: 'question' },
			{ name: 'URL Parameter', value: 'url' },
		],
		displayOptions: { show: { resource: ['logicRule'], operation: ['create'] } },
		description: 'The value that decides whether the rule matches',
	},
	{
		displayName: 'URL Parameter',
		name: 'urlParam',
		type: 'string',
		default: '',
		required: true,
		displayOptions: {
			show: { resource: ['logicRule'], operation: ['create'], sourceType: ['url'] },
		},
		description:
			'Exact name configured in the survey URL Parameters settings, including parameters stored without prefilling a question',
	},

	{
		displayName: 'Question to Watch Name or ID',
		name: 'questionId',
		type: 'options',
		typeOptions: {
			loadOptionsDependsOn: ['surveyId.value'],
			loadOptionsMethod: 'getDraftQuestions',
		},
		default: '',
		required: true,
		displayOptions: {
			show: { resource: ['logicRule'], operation: ['create'], sourceType: ['question'] },
		},
		description:
			'The answer to this question decides whether the rule fires. Choose from the list, or specify an ID using an <a href="https://docs.n8n.io/code/expressions/">expression</a>.',
	},
	{
		displayName: 'When the Value',
		name: 'condition',
		required: true,
		type: 'options',
		default: 'equals',
		displayOptions: {
			show: { resource: ['logicRule'], operation: ['create'], sourceType: ['question'] },
		},
		options: [
			{ name: 'Contains', value: 'contains' },
			{ name: 'Is', value: 'equals' },
			{ name: 'Is Answered', value: 'is-set' },
			{ name: 'Is Less Than', value: 'less-than' },
			{ name: 'Is More Than', value: 'greater-than' },
			{ name: 'Is Not', value: 'not-equals' },
			{ name: 'Is Not Answered', value: 'is-not-set' },
		],
		description:
			'How the answer is compared against the value below. Is Answered and Is Not Answered compare no value; file upload, booking and scheduling poll questions support only these two.',
	},
	{
		displayName: 'When the Value',
		name: 'condition',
		required: true,
		type: 'options',
		default: 'equals',
		displayOptions: {
			show: { resource: ['logicRule'], operation: ['create'], sourceType: ['url'] },
		},
		options: [
			{ name: 'Contains', value: 'contains' },
			{ name: 'Is', value: 'equals' },
			{ name: 'Is Less Than', value: 'less-than' },
			{ name: 'Is More Than', value: 'greater-than' },
			{ name: 'Is Not', value: 'not-equals' },
			{ name: 'Is Not Set (URL Parameter)', value: 'is-not-set' },
			{ name: 'Is Set (URL Parameter)', value: 'is-set' },
		],
		description: 'How the answer is compared against the value below',
	},
	{
		displayName: 'Answers to Compare Against Names or IDs',
		name: 'optionValues',
		type: 'multiOptions',
		typeOptions: {
			loadOptionsDependsOn: ['surveyId.value', 'questionId'],
			loadOptionsMethod: 'getQuestionOptions',
		},
		default: [],
		displayOptions: {
			show: {
				resource: ['logicRule'],
				operation: ['create'],
				sourceType: ['question'],
				condition: ['equals', 'not-equals'],
			},
		},
		description:
			'Choose at least one answer here or enter Other Value. The rule fires when the respondent chose any of these. Empty for a question with no answer list — use Other Value instead. Choose from the list, or specify IDs using an <a href="https://docs.n8n.io/code/expressions/">expression</a>.',
	},
	{
		displayName: 'Other Value',
		name: 'value',
		type: 'string',
		default: '',
		displayOptions: {
			show: {
				resource: ['logicRule'],
				operation: ['create'],
				sourceType: ['question'],
				condition: ['equals', 'not-equals'],
			},
		},
		description:
			'For questions with no answer list: true or false for a yes-no question, and the number itself for a rating, scale or NPS question',
	},
	{
		displayName: 'Value',
		name: 'value',
		type: 'string',
		default: '',
		required: true,
		displayOptions: {
			show: {
				resource: ['logicRule'],
				operation: ['create'],
				sourceType: ['question'],
				condition: ['contains', 'greater-than', 'less-than'],
			},
		},
		description: 'The text the answer has to contain, or the number it is compared against',
	},
	{
		displayName: 'Values to Compare',
		name: 'urlValues',
		type: 'string',
		default: '',
		required: true,
		typeOptions: { multipleValues: true },
		displayOptions: {
			show: {
				resource: ['logicRule'],
				operation: ['create'],
				sourceType: ['url'],
				condition: ['equals', 'not-equals', 'contains', 'greater-than', 'less-than'],
			},
		},
		description:
			'Literal, case-sensitive values. Is matches any listed value; Is Not requires the parameter to differ from every value.',
	},
	{
		// `action`, the API's name: n8n's linter reads a parameter of that name as
		// an action list and asks every option for an `action` label, which each
		// one carries.
		displayName: 'Then',
		name: 'action',
		required: true,
		type: 'options',
		default: 'show-question',
		displayOptions: {
			show: { resource: ['logicRule'], operation: ['create'] },
		},
		options: [
			{ name: 'End the Survey', value: 'end-survey', action: 'End the survey' },
			{ name: 'Hide a Page', value: 'hide-page', action: 'Hide a page' },
			{ name: 'Hide Another Question', value: 'hide-question', action: 'Hide another question' },
			{ name: 'Show a Page', value: 'show-page', action: 'Show a page' },
			{ name: 'Show Another Question', value: 'show-question', action: 'Show another question' },
			{
				name: 'Skip Ahead to Another Question',
				value: 'skip-to',
				action: 'Skip ahead to another question',
			},
		],
		description: 'What happens when the rule matches',
	},
	{
		displayName: 'Question to Act On Name or ID',
		name: 'targetQuestionId',
		type: 'options',
		typeOptions: {
			loadOptionsDependsOn: ['surveyId.value'],
			loadOptionsMethod: 'getDraftQuestions',
		},
		default: '',
		required: true,
		displayOptions: {
			show: {
				resource: ['logicRule'],
				operation: ['create'],
				action: ['skip-to', 'show-question', 'hide-question'],
			},
		},
		description:
			'The question that is skipped to, shown or hidden. Choose from the list, or specify an ID using an <a href="https://docs.n8n.io/code/expressions/">expression</a>.',
	},

	{
		displayName: 'Target Page ID',
		name: 'targetPageId',
		type: 'string',
		default: '',
		required: true,
		displayOptions: {
			show: {
				resource: ['logicRule'],
				operation: ['create'],
				action: ['show-page', 'hide-page'],
			},
		},
		description: 'Page identifier from Survey → Get to show or hide',
	},

	/* -------------------------------------------------------------------- */
	/*                          update / delete row                         */
	/* -------------------------------------------------------------------- */
	{
		displayName: 'Logic Rule Name or ID',
		name: 'ruleId',
		type: 'options',
		typeOptions: { loadOptionsDependsOn: ['surveyId.value'], loadOptionsMethod: 'getLogicRules' },
		default: '',
		required: true,
		displayOptions: { show: { resource: ['logicRule'], operation: ['delete'] } },
		description:
			'The rule to delete, written out as it reads in the survey. Choose from the list, or specify an ID using an <a href="https://docs.n8n.io/code/expressions/">expression</a>.',
	},
];
