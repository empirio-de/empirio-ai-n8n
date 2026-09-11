import { NodeOperationError } from 'n8n-workflow';
import type { IDataObject, INodeProperties, PreSendAction } from 'n8n-workflow';
import { logicRuleFields } from './LogicRuleDescription';

const parts = ['question', 'condition', 'values', 'action', 'target'];
const targeted = ['skip-to', 'show-question', 'hide-question'];
const conditions = ['equals', 'not-equals', 'contains', 'greater-than', 'less-than'];
function field(name: string, part: string): INodeProperties {
	const source = logicRuleFields.find((item) => item.name === name)!;
	const result = { ...source, displayOptions: { show: { edit: ['update'], ruleFields: [part] } } };
	delete result.routing;
	return result;
}
const target = field('targetQuestionId', 'action');
target.displayOptions!.show!.ruleAction = targeted;
const targetOnly = field('targetQuestionId', 'target');
targetOnly.displayOptions!.hide = { ruleFields: ['action'] };
const optionValues = field('optionValues', 'values');
optionValues.typeOptions = {
	loadOptionsMethod: 'getBuilderRuleOptions',
	loadOptionsDependsOn: ['surveyId', '&ruleId', '&ruleFields', '&questionId'],
};
export const logicUpdateFields: INodeProperties[] = [
	{
		displayName: 'What to Change',
		name: 'ruleFields',
		type: 'multiOptions',
		noDataExpression: true,
		default: ['action'],
		required: true,
		displayOptions: { show: { edit: ['update'] } },
		options: [
			{ name: 'Action', value: 'action' },
			{ name: 'Compared Values', value: 'values' },
			{ name: 'Condition', value: 'condition' },
			{ name: 'Question to Watch', value: 'question' },
			{ name: 'Target Question', value: 'target' },
		],
		description:
			'Only selected properties are sent. All other rule properties keep their current values.',
	},
	field('questionId', 'question'),
	field('condition', 'condition'),
	optionValues,
	{
		...field('value', 'values'),
		displayName: 'Other Values',
		typeOptions: { multipleValues: true },
		description:
			'Text, true/false, or scores for questions without answer options. Each entry is one comparison value.',
	},
	field('ruleAction', 'action'),
	target,
	targetOnly,
];

/** Build a patch from explicit selections, never from hidden fields or editor snapshots. */
export const buildLogicRuleUpdateIntoBody: PreSendAction = async function (requestOptions) {
	const fail = (message: string): never => {
		throw new NodeOperationError(this.getNode(), message);
	};
	const read = (name: string) => this.getNodeParameter(name, '');
	const text = (name: string, label: string): string => {
		const value = read(name);
		return typeof value === 'string' && value.trim() ? value.trim() : fail(`Choose ${label}`);
	};
	const selected = this.getNodeParameter('ruleFields', ['action']);
	if (
		!Array.isArray(selected) ||
		!selected.length ||
		selected.some((part) => !parts.includes(String(part)))
	)
		fail('Choose at least one valid rule property to change');
	const chosen = selected as string[];
	const changes: IDataObject = {};
	if (chosen.includes('question'))
		changes.question_id = text('questionId', 'the question to watch');
	if (chosen.includes('condition')) {
		changes.condition = text('condition', 'a comparison');
		if (!conditions.includes(String(changes.condition))) fail('Choose a valid comparison');
	}
	if (chosen.includes('values')) {
		const list = (value: unknown): string[] =>
			(Array.isArray(value) ? value : [value])
				.filter((item): item is string => typeof item === 'string' && Boolean(item.trim()))
				.map((item) => item.trim());
		changes.values = [...list(read('optionValues')), ...list(read('value'))];
		if (!(changes.values as string[]).length) fail('Choose or enter at least one value to compare');
	}
	if (chosen.includes('action')) {
		changes.action = text('ruleAction', 'an action');
		if (![...targeted, 'end-survey'].includes(String(changes.action)))
			fail('Choose a valid action');
		if (targeted.includes(String(changes.action)))
			changes.target_question_id = text('targetQuestionId', 'the target question');
	} else if (chosen.includes('target'))
		changes.target_question_id = text('targetQuestionId', 'the target question');
	if (changes.question_id && changes.question_id === changes.target_question_id)
		fail('A rule cannot act on the question it watches');
	return {
		...requestOptions,
		body: {
			...(requestOptions.body as IDataObject),
			logic_rule_operations: [
				{ op: 'update', rule_id: text('ruleId', 'a logic rule to update'), changes },
			],
		},
	};
};
