import { NodeOperationError } from 'n8n-workflow';
import type { IDataObject, INodeProperties, PreSendAction } from 'n8n-workflow';
import { logicRuleFields } from './LogicRuleDescription';

const parts = ['question', 'condition', 'values', 'action', 'target'];
const targeted = ['skip-to', 'show-question', 'hide-question'];
const conditions = [
	'equals',
	'not-equals',
	'contains',
	'greater-than',
	'less-than',
	'is-set',
	'is-not-set',
];
function field(name: string, part: string): INodeProperties {
	const source = logicRuleFields.find(
		(item) =>
			item.name === name &&
			(name !== 'condition' || item.displayOptions?.show?.sourceType?.includes('url')),
	)!;
	const result = { ...source, displayOptions: { show: { op: ['update'], ruleFields: [part] } } };
	delete result.routing;
	return result;
}
const target = field('targetQuestionId', 'action');
target.displayOptions!.show!.action = targeted;
const targetOnly = field('targetQuestionId', 'target');
targetOnly.displayOptions!.hide = { ruleFields: ['action'] };
const optionValues = field('optionValues', 'values');
optionValues.typeOptions = {
	loadOptionsMethod: 'getBuilderRuleOptions',
	loadOptionsDependsOn: ['surveyId.value', '&ruleId', '&ruleFields', '&questionId'],
};
export const logicUpdateFields: INodeProperties[] = [
	{
		displayName: 'What to Change',
		name: 'ruleFields',
		type: 'multiOptions',
		noDataExpression: true,
		default: ['action'],
		required: true,
		displayOptions: { show: { op: ['update'] } },
		options: [
			{ name: 'Action', value: 'action' },
			{ name: 'Compared Values', value: 'values' },
			{ name: 'Condition', value: 'condition' },
			{ name: 'Source', value: 'question' },
			{ name: 'Target Question', value: 'target' },
		],
		description:
			'Only selected properties are sent. All other rule properties keep their current values.',
	},
	field('sourceType', 'question'),
	{
		...field('questionId', 'question'),
		displayOptions: {
			show: { op: ['update'], ruleFields: ['question'], sourceType: ['question'] },
		},
	},
	{
		...field('urlParam', 'question'),
		displayOptions: { show: { op: ['update'], ruleFields: ['question'], sourceType: ['url'] } },
	},
	{
		...field('condition', 'condition'),
		// One list for both sources: the rule's source may stay unchanged here.
		options: [
			{ name: 'Contains', value: 'contains' },
			{ name: 'Is', value: 'equals' },
			{ name: 'Is Answered (Question) or Is Set (URL Parameter)', value: 'is-set' },
			{ name: 'Is Less Than', value: 'less-than' },
			{ name: 'Is More Than', value: 'greater-than' },
			{ name: 'Is Not', value: 'not-equals' },
			{ name: 'Is Not Answered (Question) or Is Not Set (URL Parameter)', value: 'is-not-set' },
		],
		description:
			'How the source is compared. The presence checks compare no value; file upload, booking and scheduling poll questions support only them.',
	},
	{
		...optionValues,
		displayOptions: {
			show: { op: ['update'], ruleFields: ['values'] },
			hide: { condition: ['is-set', 'is-not-set'], sourceType: ['url'] },
		},
	},
	{
		...field('value', 'values'),
		displayOptions: {
			show: { op: ['update'], ruleFields: ['values'] },
			hide: { condition: ['is-set', 'is-not-set'] },
		},
		displayName: 'Other Values',
		typeOptions: { multipleValues: true },
		description:
			'Text, true/false, or scores for questions without answer options. Each entry is one comparison value.',
	},
	field('action', 'action'),
	target,
	{
		...field('targetPageId', 'action'),
		displayOptions: {
			show: { op: ['update'], ruleFields: ['action'], action: ['show-page', 'hide-page'] },
		},
	},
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
	const isUrl = read('sourceType') === 'url';
	if (chosen.includes('question')) {
		if (isUrl) changes.url_param = text('urlParam', 'a configured URL parameter');
		else changes.question_id = text('questionId', 'the question to watch');
	}
	if (chosen.includes('condition')) {
		changes.condition = text('condition', 'a comparison');
		if (!conditions.includes(String(changes.condition))) fail('Choose a valid comparison');
	}
	const presence = ['is-set', 'is-not-set'].includes(String(changes.condition));
	if (presence) changes.values = [];
	if (chosen.includes('values') && !presence) {
		const list = (value: unknown): string[] =>
			(Array.isArray(value) ? value : [value]).filter(
				(item): item is string => typeof item === 'string' && item.length > 0,
			);
		changes.values = [...(isUrl ? [] : list(read('optionValues'))), ...list(read('value'))];
		if (!(changes.values as string[]).length) fail('Choose or enter at least one value to compare');
	}
	if (chosen.includes('action')) {
		changes.action = text('action', 'an action');
		if (![...targeted, 'show-page', 'hide-page', 'end-survey'].includes(String(changes.action)))
			fail('Choose a valid action');
		if (['show-page', 'hide-page'].includes(String(changes.action)))
			changes.target_page_id = text('targetPageId', 'the target page');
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
