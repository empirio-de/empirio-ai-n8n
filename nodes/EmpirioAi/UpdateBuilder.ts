import { NodeOperationError } from 'n8n-workflow';
import type {
	IDataObject,
	IExecuteSingleFunctions,
	IHttpRequestOptions,
	INodeProperties,
	PreSendAction,
} from 'n8n-workflow';
import { questionFields } from './QuestionDescription';
import { answerOptionFields } from './AnswerOptionDescription';
import { logicRuleFields } from './LogicRuleDescription';
import { logicUpdateFields, buildLogicRuleUpdateIntoBody } from './LogicRuleUpdate';
import { translationFields } from './TranslationDescription';
import {
	buildQuestionAddIntoBody,
	buildQuestionUpdateIntoBody,
	buildQuestionDeleteIntoBody,
	buildOptionAddIntoBody,
	buildOptionRenameIntoBody,
	buildOptionDeleteIntoBody,
	buildLogicRuleAddIntoBody,
	buildLogicRuleDeleteIntoBody,
	buildSurveyTranslationIntoBody,
	buildQuestionTranslationIntoBody,
} from './GenericFunctions';

const manualUpdate = { resource: ['survey'], operation: ['update'], mode: ['manual'] };

/**
 * Reuse the single-edit forms inside a row, with row-local display conditions.
 *
 * `op` goes FIRST in the rebuilt `show`, and that order is load bearing.
 * `displayParameter` walks a `show` object in key order and returns *true* the
 * moment it meets a value it cannot resolve (n8n-workflow/node-helpers.js) — an
 * expression is one. A question field's own condition is on `type`, which an
 * author may fill with an expression, so with `type` checked first the field
 * would show on every row — and n8n builds an AI tool's schema from whatever
 * survives that pruning.
 */
function rowFields(
	fields: INodeProperties[],
	operations: Record<string, string>,
): INodeProperties[] {
	return fields.flatMap((field) => {
		const show = { ...field.displayOptions?.show };
		const previous = show.operation as string[] | undefined;
		const active = previous
			? previous.filter((op) => operations[op]).map((op) => operations[op])
			: Object.values(operations);
		if (!active.length) return [];
		delete show.resource;
		delete show.operation;
		const rest = { ...field };
		delete rest.routing;
		if (rest.typeOptions?.loadOptionsMethod === 'getQuestionOptions')
			rest.typeOptions = {
				...rest.typeOptions,
				loadOptionsMethod: 'getBuilderQuestionOptions',
				loadOptionsDependsOn: ['surveyId.value', '&questionId', '&field'],
			};
		return [
			{ ...rest, displayOptions: { ...field.displayOptions, show: { op: active, ...show } } },
		];
	});
}

function orderField(options: boolean): INodeProperties {
	return {
		displayName: options ? 'Answer Order (Names or IDs)' : 'Question Order (Names or IDs)',
		name: 'order',
		type: 'multiOptions',
		default: [],
		required: true,
		typeOptions: {
			loadOptionsMethod: options ? 'getBuilderQuestionOptions' : 'getDraftQuestions',
			loadOptionsDependsOn: options
				? ['surveyId.value', '&questionId', '&field']
				: ['surveyId.value'],
		},
		displayOptions: { show: { op: ['reorder'] } },
		description:
			'Select every item in its new order, or provide an ordered list using an <a href="https://docs.n8n.io/code/expressions/">expression</a>. Each item must occur exactly once.',
	};
}

function group(
	name: string,
	displayName: string,
	choices: Array<{ name: string; value: string }>,
	fields: INodeProperties[],
): INodeProperties {
	return {
		displayName,
		name,
		type: 'fixedCollection',
		default: {},
		typeOptions: { multipleValues: true, sortable: true },
		placeholder: 'Add Change',
		description:
			'Changes to apply together. Targets come from the working draft or an earlier workflow step.',
		displayOptions: { show: { ...manualUpdate, editInput: ['builder'] } },
		options: [
			{
				name: 'change',
				displayName: 'Change',
				values: [
					{
						// `op`, as each entry of the operation lists is keyed.
						displayName: 'Change',
						name: 'op',
						type: 'options',
						noDataExpression: true,
						options: choices,
						default: '',
						required: true,
						description: 'The change to apply',
					},
					...fields,
				],
			},
		],
	};
}

const questionRows = rowFields(questionFields, {
	create: 'add',
	update: 'update',
	delete: 'delete',
});
const questionUpdates = questionRows.find((field) => field.name === 'updateFields')!;
questionUpdates.options = [
	...(questionUpdates.options ?? []),
	{
		displayName: 'Content',
		name: 'content',
		type: 'string',
		default: '',
		typeOptions: { rows: 3 },
		description: 'Body text of a content block or consent question. Images (`&lt;img&gt;` with an `https` URL, imported like an option image: PNG, JPEG or WebP, at most 5 MiB, 6,000 pixels per side and 16 megapixels) only in content blocks.',
	},
	{
		displayName: 'Scale Maximum',
		name: 'max',
		type: 'number',
		default: 5,
		typeOptions: { minValue: 1 },
		description: 'Maximum of a rating or scale. It must be supported by the question type.',
	},
];

const optionRows = rowFields(answerOptionFields, {
	create: 'add',
	rename: 'rename',
	delete: 'delete',
});
for (const field of optionRows) {
	if (['questionId', 'field'].includes(field.name)) field.displayOptions = undefined;
}
const logicRows = rowFields(logicRuleFields, { create: 'add', delete: 'delete' });
const ruleSelector = logicRows.find((field) => field.name === 'ruleId')!;
ruleSelector.displayOptions!.show!.op = ['update', 'delete'];
ruleSelector.description =
	'The existing rule to change or delete. Choose from the list, or specify an ID using an <a href="https://docs.n8n.io/code/expressions/">expression</a>.';
logicRows.push(...logicUpdateFields);

const translationRows = rowFields(
	translationFields.filter((field) => field.name !== 'optionLabels'),
	{ updateSurvey: 'survey', updateQuestion: 'question' },
);
for (const field of translationRows) {
	const active = field.displayOptions?.show?.op;
	if (
		Array.isArray(active) &&
		['locale', 'questionId', 'status', 'translationNotice'].includes(field.name)
	)
		active.push('option');
}
for (const name of ['field', 'optionId']) {
	const source = optionRows.find((field) => field.name === name)!;
	translationRows.push({ ...source, displayOptions: { show: { op: ['option'] } } });
}
translationRows.push({
	displayName: 'Translation',
	name: 'label',
	type: 'string',
	default: '',
	required: true,
	description: 'Translated answer label',
	displayOptions: { show: { op: ['option'] } },
});

export const updateBuilderFields: INodeProperties[] = [
	{
		displayName: 'Input',
		name: 'editInput',
		type: 'options',
		noDataExpression: true,
		default: 'builder',
		options: [
			{ name: 'Builder', value: 'builder' },
			{ name: 'JSON', value: 'json' },
		],
		displayOptions: { show: manualUpdate },
		description:
			'Build changes from fields, or supply operation lists as JSON. General settings are available in both modes.',
	},
	group(
		'questionOperations',
		'Questions',
		[
			{ name: 'Add', value: 'add' },
			{ name: 'Update', value: 'update' },
			{ name: 'Delete', value: 'delete' },
			{ name: 'Reorder', value: 'reorder' },
		],
		[...questionRows, orderField(false)],
	),
	group(
		'optionOperations',
		'Answer Options',
		[
			{ name: 'Add', value: 'add' },
			{ name: 'Rename', value: 'rename' },
			{ name: 'Delete', value: 'delete' },
			{ name: 'Reorder', value: 'reorder' },
		],
		[...optionRows, orderField(true)],
	),
	group(
		'logicRuleOperations',
		'Logic Rules',
		[
			{ name: 'Add', value: 'add' },
			{ name: 'Update', value: 'update' },
			{ name: 'Delete', value: 'delete' },
		],
		logicRows,
	),
	group(
		'translations',
		'Translations',
		[
			{ name: 'Survey Text', value: 'survey' },
			{ name: 'Question', value: 'question' },
			{ name: 'Answer Option', value: 'option' },
		],
		translationRows,
	),
];

const compilers: Record<string, Record<string, PreSendAction>> = {
	questionOperations: {
		add: buildQuestionAddIntoBody,
		update: buildQuestionUpdateIntoBody,
		delete: buildQuestionDeleteIntoBody,
	},
	optionOperations: {
		add: buildOptionAddIntoBody,
		rename: buildOptionRenameIntoBody,
		delete: buildOptionDeleteIntoBody,
	},
	logicRuleOperations: {
		add: buildLogicRuleAddIntoBody,
		update: buildLogicRuleUpdateIntoBody,
		delete: buildLogicRuleDeleteIntoBody,
	},
	translations: {
		survey: buildSurveyTranslationIntoBody,
		question: buildQuestionTranslationIntoBody,
	},
};
/** Each builder group, named like the request key it fills. */
const sections: Record<string, string> = {
	questionOperations: 'question_operations',
	optionOperations: 'option_operations',
	logicRuleOperations: 'logic_rule_operations',
	translations: 'translations',
};

function object(value: unknown): value is IDataObject {
	return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function mergeTranslations(target: IDataObject, patch: IDataObject): void {
	for (const [key, value] of Object.entries(patch)) {
		if (['__proto__', 'constructor', 'prototype'].includes(key))
			throw new Error('Invalid translation key');
		if (object(value)) {
			if (!object(target[key])) target[key] = {};
			mergeTranslations(target[key] as IDataObject, value);
		} else if (Object.prototype.hasOwnProperty.call(target, key) && target[key] !== value) {
			throw new Error(`Conflicting translations for ${key}`);
		} else target[key] = value;
	}
}

/** Only row parameters may reach a single-edit compiler; no root field can leak into it. */
function rowContext(context: IExecuteSingleFunctions, row: IDataObject): IExecuteSingleFunctions {
	return new Proxy(context, {
		get(target, key) {
			if (key === 'getNodeParameter')
				return (name: string, fallback?: unknown) => row[name] ?? fallback;
			const value = Reflect.get(target, key);
			return typeof value === 'function' ? value.bind(target) : value;
		},
	});
}

export const buildUpdateIntoBody: PreSendAction = async function (requestOptions) {
	const body = { ...((requestOptions.body ?? {}) as IDataObject) };
	if (this.getNodeParameter('mode', 'manual') === 'ai') return requestOptions;
	const input = String(this.getNodeParameter('editInput', 'json'));
	if (!['builder', 'json'].includes(input))
		throw new NodeOperationError(this.getNode(), 'Choose Builder or JSON');
	if (input === 'json') return requestOptions;
	for (const key of Object.values(sections)) delete body[key];
	for (const [groupName, section] of Object.entries(sections)) {
		const collection = this.getNodeParameter(groupName, {}) as IDataObject;
		const rows = collection?.change ?? [];
		if (!Array.isArray(rows) || rows.length > 1000)
			throw new NodeOperationError(
				this.getNode(),
				`${groupName} must contain at most 1000 changes`,
			);
		for (const [index, row] of rows.entries()) {
			if (!object(row))
				throw new NodeOperationError(
					this.getNode(),
					`${groupName}: change ${index + 1} must be an object`,
				);
			const op = String(row.op ?? '');
			let patch: IDataObject;
			if (groupName === 'translations' && op === 'option') {
				const field = String(row.field ?? 'options');
				if (!['options', 'matrix_rows', 'matrix_columns'].includes(field))
					throw new NodeOperationError(this.getNode(), 'Choose a valid answer list');
				const result = await buildQuestionTranslationIntoBody.call(
					rowContext(this, {
						...row,
						text: {},
						optionLabels: { label: [{ optionId: row.optionId, label: row.label }] },
					}),
					{ ...requestOptions, body: {} } as IHttpRequestOptions,
				);
				patch = result.body as IDataObject;
				const locale = String(row.locale).trim();
				const questionId = String(row.questionId).trim();
				const translated = (
					((patch.translations as IDataObject).questions as IDataObject)[locale] as IDataObject
				)[questionId] as IDataObject;
				if (field !== 'options') {
					translated[field] = translated.options;
					delete translated.options;
				}
			} else if (op === 'reorder' && ['questionOperations', 'optionOperations'].includes(groupName)) {
				if (
					!Array.isArray(row.order) ||
					!row.order.length ||
					row.order.some((id) => typeof id !== 'string' || !id.trim()) ||
					new Set(row.order).size !== row.order.length
				) {
					throw new NodeOperationError(this.getNode(), 'Choose every item once in the new order');
				}
				if (groupName === 'optionOperations' && !String(row.questionId ?? '').trim())
					throw new NodeOperationError(
						this.getNode(),
						'Choose the question whose options should be reordered',
					);
				patch = {
					[section]: [
						{
							op: 'reorder',
							order: row.order,
							...(groupName === 'optionOperations'
								? { question_id: row.questionId, field: row.field ?? 'options' }
								: {}),
						},
					],
				};
			} else {
				const compile = compilers[groupName]?.[op];
				if (!compile)
					throw new NodeOperationError(
						this.getNode(),
						`${groupName}: choose a valid change for entry ${index + 1}`,
					);
				const result = await compile.call(rowContext(this, row), {
					...requestOptions,
					body: {},
				} as IHttpRequestOptions);
				patch = result.body as IDataObject;
			}
			if (section === 'translations') {
				const translations = (body.translations ?? {}) as IDataObject;
				try {
					mergeTranslations(translations, patch.translations as IDataObject);
				} catch (error) {
					throw new NodeOperationError(this.getNode(), error as Error);
				}
				body.translations = translations;
			} else {
				body[section] = [
					...((body[section] ?? []) as IDataObject[]),
					...(patch[section] as IDataObject[]),
				];
			}
		}
	}
	requestOptions.body = body;
	return requestOptions;
};
