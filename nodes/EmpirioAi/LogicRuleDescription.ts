import type { INodeProperties } from 'n8n-workflow';

/**
 * A survey's branching rules — the form `survey:update`'s builder shows as its
 * Logic Rules rows (see `UpdateBuilder.ts`); not a resource of its own.
 *
 * Four of a rule's five fields are closed lists — the question it watches, the
 * comparison, what to do, and the question that happens to. Only the compared
 * value is open, and what it may hold depends on the watched question: an
 * option identifier for a choice question, `true`/`false` for a yes-no, a score
 * for a rating or scale, and free text for the comparisons that are not
 * equality at all.
 *
 * So the value field branches on the **comparison** rather than on the
 * question's type, and that is a parity decision: the comparison is a parameter
 * of this form, which `displayOptions` can read, where the type is not —
 * it lives inside the survey. Branching on the type would have produced a form
 * that works in one integration and nowhere else.
 */

export const logicRuleFields: INodeProperties[] = [
	{
		displayName:
			'Branching needs a plan that includes it. A survey that exceeds its plan is written without complaint and then <b>refuses to publish</b> — check <code>plan_gate</code> on a Survey Get if a publish comes back with <code>plan_features_exceeded</code>.',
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
		displayName: 'Question to Watch Name or ID',
		name: 'questionId',
		type: 'options',
		typeOptions: { loadOptionsDependsOn: ['surveyId'], loadOptionsMethod: 'getDraftQuestions' },
		default: '',
		required: true,
		displayOptions: { show: { resource: ['logicRule'], operation: ['create'] } },
		description:
			'The answer to this question decides whether the rule fires. Choose from the list, or specify an ID using an <a href="https://docs.n8n.io/code/expressions/">expression</a>.',
	},
	{
		displayName: 'When the Answer',
		name: 'condition',
		required: true,
		type: 'options',
		default: 'equals',
		displayOptions: { show: { resource: ['logicRule'], operation: ['create'] } },
		options: [
			{ name: 'Contains', value: 'contains' },
			{ name: 'Is', value: 'equals' },
			{ name: 'Is Less Than', value: 'less-than' },
			{ name: 'Is More Than', value: 'greater-than' },
			{ name: 'Is Not', value: 'not-equals' },
		],
		description: 'How the answer is compared against the value below',
	},
	{
		displayName: 'Answers to Compare Against Names or IDs',
		name: 'optionValues',
		type: 'multiOptions',
		typeOptions: {
			loadOptionsDependsOn: ['surveyId', 'questionId'],
			loadOptionsMethod: 'getQuestionOptions',
		},
		default: [],
		displayOptions: {
			show: {
				resource: ['logicRule'],
				operation: ['create'],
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
				condition: ['contains', 'greater-than', 'less-than'],
			},
		},
		description:
			'The text the answer has to contain, or the number it is compared against',
	},
	{
		displayName: 'Then',
		name: 'ruleAction',
		required: true,
		type: 'options',
		default: 'show-question',
		displayOptions: { show: { resource: ['logicRule'], operation: ['create'] } },
		options: [
			{ name: 'End the Survey', value: 'end-survey' },
			{ name: 'Hide Another Question', value: 'hide-question' },
			{ name: 'Show Another Question', value: 'show-question' },
			{ name: 'Skip Ahead to Another Question', value: 'skip-to' },
		],
		description: 'What happens when the rule matches',
	},
	{
		displayName: 'Question to Act On Name or ID',
		name: 'targetQuestionId',
		type: 'options',
		typeOptions: { loadOptionsDependsOn: ['surveyId'], loadOptionsMethod: 'getDraftQuestions' },
		default: '',
		required: true,
		displayOptions: {
			show: {
				resource: ['logicRule'],
				operation: ['create'],
				ruleAction: ['skip-to', 'show-question', 'hide-question'],
			},
		},
		description:
			'The question that is skipped to, shown or hidden. Choose from the list, or specify an ID using an <a href="https://docs.n8n.io/code/expressions/">expression</a>.',
	},

	/* -------------------------------------------------------------------- */
	/*                          update / delete row                         */
	/* -------------------------------------------------------------------- */
	{
		displayName: 'Logic Rule Name or ID',
		name: 'ruleId',
		type: 'options',
		typeOptions: { loadOptionsDependsOn: ['surveyId'], loadOptionsMethod: 'getLogicRules' },
		default: '',
		required: true,
		displayOptions: { show: { resource: ['logicRule'], operation: ['delete'] } },
		description:
			'The rule to delete, written out as it reads in the survey. Choose from the list, or specify an ID using an <a href="https://docs.n8n.io/code/expressions/">expression</a>.',
	},
];
