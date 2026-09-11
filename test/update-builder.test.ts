import { NodeHelpers } from 'n8n-workflow';
import type { INodeParameters } from 'n8n-workflow';
import { describe, expect, it, vi } from 'vitest';
import { EmpirioAi } from '../nodes/EmpirioAi/EmpirioAi.node';
import { buildUpdateIntoBody } from '../nodes/EmpirioAi/UpdateBuilder';
import { parseJsonIntoBody } from '../nodes/EmpirioAi/GenericFunctions';
import {
	getBuilderQuestionOptions,
	getBuilderRuleOptions,
} from '../nodes/EmpirioAi/QuestionOptions';
const description = new EmpirioAi().description;
function context(params: Record<string, unknown>) {
	const stored = { resource: 'survey', operation: 'update', mode: 'manual', ...params };
	const resolved = NodeHelpers.getNodeParameters(
		description.properties,
		stored as INodeParameters,
		true,
		false,
		{ typeVersion: 1 } as never,
		description,
	)!;
	return {
		getNode: () => ({ name: 'Survey', typeVersion: 1, parameters: resolved }),
		getNodeParameter: (path: string, fallback?: unknown) => {
			let value: unknown = resolved;
			for (const part of path.split('.'))
				value =
					value && typeof value === 'object' ? (value as Record<string, unknown>)[part] : undefined;
			return value ?? fallback;
		},
	};
}
async function build(params: Record<string, unknown>) {
	return (
		await buildUpdateIntoBody.call(context(params) as never, { body: { mode: 'manual' } } as never)
	).body;
}
describe('Update Survey builder', () => {
	it('preserves description-only translations in saved workflows after field resolution', async () => {
		expect(
			await build({
				translationChanges: {
					change: [{ edit: 'survey', locale: 'de-DE', text: { description: 'Saved description' } }],
				},
			}),
		).toMatchObject({
			translations: { metadata: { 'de-DE': { description: 'Saved description' } } },
		});
	});
	it.each([
		['create', 'additionalFields'],
		['update', 'updateFields'],
	])('preserves saved %s descriptions without adding empty defaults', (operation, field) => {
		const saved = context({ operation, [field]: { description: 'Saved description' } });
		expect(saved.getNodeParameter(field)).toHaveProperty('description', 'Saved description');
		expect(context({ operation, [field]: {} }).getNodeParameter(field)).not.toHaveProperty(
			'description',
		);
	});

	it('compiles different question types and edits in one request through real n8n field resolution', async () => {
		expect(
			await build({
				questionChanges: {
					change: [
						{ edit: 'add', type: 'rating', question: 'Score?', max: 5 },
						{
							edit: 'add',
							type: 'single-choice',
							question: 'Channel?',
							answerOptions: { entry: [{ label: 'Email' }, { label: 'Phone' }] },
						},
						{
							edit: 'update',
							questionId: 'q_existing',
							updateFields: { required: false, clearSubtitle: true },
						},
					],
				},
			}),
		).toEqual({
			mode: 'manual',
			question_operations: [
				{
					op: 'add',
					position: { type: 'end' },
					question: { type: 'rating', question: 'Score?', max: 5 },
				},
				{
					op: 'add',
					position: { type: 'end' },
					question: { type: 'single-choice', question: 'Channel?', options: ['Email', 'Phone'] },
				},
				{
					op: 'update',
					question_id: 'q_existing',
					changes: { required: false, subtitle: '', show_subtitle: false },
				},
			],
		});
	});
	it('keeps row-local question and option identities', async () => {
		expect(
			await build({
				optionChanges: {
					change: [
						{ edit: 'rename', questionId: 'q_first', optionId: 'opt_a', label: 'New A' },
						{
							edit: 'delete',
							questionId: 'q_second',
							optionId: 'opt_b',
							optionField: 'matrix_rows',
						},
					],
				},
			}),
		).toMatchObject({
			option_operations: [
				{ op: 'rename', question_id: 'q_first', option_id: 'opt_a', label: 'New A' },
				{ op: 'delete', question_id: 'q_second', option_id: 'opt_b', field: 'matrix_rows' },
			],
		});
	});
	it('merges translations for multiple questions and languages', async () => {
		expect(
			await build({
				translationChanges: {
					change: [
						{ edit: 'survey', locale: 'de-DE', text: { title: 'Titel' } },
						{ edit: 'question', locale: 'de-DE', questionId: 'q_a', text: { question: 'Frage A' } },
						{ edit: 'question', locale: 'de-DE', questionId: 'q_b', text: { question: 'Frage B' } },
					],
				},
			}),
		).toMatchObject({
			translations: {
				metadata: { 'de-DE': { title: 'Titel' } },
				questions: { 'de-DE': { q_a: { question: 'Frage A' }, q_b: { question: 'Frage B' } } },
			},
		});
	});
	it('builds logic updates from the selected rule and drops stale target fields for end-survey', async () => {
		expect(
			await build({
				logicChanges: {
					change: [
						{
							edit: 'update',
							ruleId: 'rule_a',
							questionId: 'q_a',
							value: 'yes',
							ruleAction: 'end-survey',
							targetQuestionId: 'q_stale',
						},
					],
				},
			}),
		).toMatchObject({
			logic_rule_operations: [
				{
					op: 'update',
					rule_id: 'rule_a',
					changes: {
						action: 'end-survey',
					},
				},
			],
		});
	});
	it('ignores stale invalid JSON while using the builder', async () => {
		const ctx = context({ editInput: 'builder', updateFields: { questionOperations: 'invalid' } });
		const result = await parseJsonIntoBody(
			'updateFields.questionOperations',
			'question_operations',
			'Questions',
			'array',
		).call(ctx as never, { body: {} } as never);
		expect(result.body).toEqual({});
	});
	it('ignores stale builder changes in JSON mode', async () => {
		expect(
			await build({
				editInput: 'json',
				questionChanges: { change: [{ edit: 'delete', questionId: 'q_a' }] },
			}),
		).toEqual({ mode: 'manual' });
	});
});

it('translates matrix labels through a flat row and merges them with question text', async () => {
	expect(
		await build({
			translationChanges: {
				change: [
					{ edit: 'question', locale: 'de-DE', questionId: 'q_a', text: { question: 'Matrix' } },
					{
						edit: 'option',
						locale: 'de-DE',
						questionId: 'q_a',
						optionField: 'matrix_columns',
						optionId: 'opt_a',
						label: 'Gut',
					},
				],
			},
		}),
	).toMatchObject({
		translations: {
			questions: { 'de-DE': { q_a: { question: 'Matrix', matrix_columns: { opt_a: 'Gut' } } } },
		},
	});
});
it('rejects conflicting translations instead of silently overwriting a row', async () => {
	await expect(
		build({
			translationChanges: {
				change: [
					{ edit: 'survey', locale: 'de-DE', text: { title: 'First' } },
					{ edit: 'survey', locale: 'de-DE', text: { title: 'Second' } },
				],
			},
		}),
	).rejects.toThrow('Conflicting translations');
});
it('loads options for the current row and its matrix axis, using the root survey', async () => {
	const read = vi.fn(
		(name: string) =>
			({
				surveyId: { mode: 'id', value: '3f8d4b21-7a95-4c6e-89b1-2d5e7f1c9a34' },
				'&questionId': 'q_b',
				'&optionField': 'matrix_rows',
				questionId: 'q_wrong',
			})[name],
	);
	const request = vi.fn(async () => ({
		ok: true,
		data: {
			draft: {
				questions: [{ question_id: 'q_b', matrix_rows: [{ option_id: 'opt_b', label: 'Row B' }] }],
			},
		},
	}));
	const ctx = {
		getNodeParameter: (_name: string, fallback: unknown) => fallback,
		getCurrentNodeParameter: read,
		getNode: () => ({ name: 'Survey' }),
		getCredentials: async () => ({ apiKey: 'test' }),
		helpers: { httpRequestWithAuthentication: request },
	};
	expect(await getBuilderQuestionOptions.call(ctx as never)).toEqual([
		{ name: '1. Row B', value: 'opt_b' },
	]);
	expect(read).toHaveBeenCalledWith('&questionId', undefined);
	expect(read).toHaveBeenCalledWith('&optionField', undefined);
	expect(read).toHaveBeenCalledWith('surveyId', { extractValue: true });
});

describe('partial logic edits', () => {
	it.each([
		{ ruleFields: ['condition'], condition: 'not-equals', expected: { condition: 'not-equals' } },
		{ ruleFields: ['values'], value: ['0', 'false'], expected: { values: ['0', 'false'] } },
		{
			ruleFields: ['question', 'condition', 'values'],
			questionId: 'q_new',
			condition: 'contains',
			value: 'hello',
			expected: { question_id: 'q_new', condition: 'contains', values: ['hello'] },
		},
		{
			ruleFields: ['target'],
			targetQuestionId: 'q_new',
			expected: { target_question_id: 'q_new' },
		},
		{
			ruleFields: ['action'],
			ruleAction: 'skip-to',
			targetQuestionId: 'q_new',
			expected: { action: 'skip-to', target_question_id: 'q_new' },
		},
		{
			ruleFields: ['action', 'target'],
			ruleAction: 'end-survey',
			targetQuestionId: 'q_stale',
			expected: { action: 'end-survey' },
		},
	])('sends only selected properties: $ruleFields', async ({ expected, ...row }) => {
		const body = await build({
			logicChanges: {
				change: [
					{
						edit: 'update',
						ruleId: 'rule_a',
						questionId: 'q_stale',
						condition: 'equals',
						value: 'stale',
						ruleAction: 'show-question',
						targetQuestionId: 'q_stale',
						...row,
					},
				],
			},
		});
		expect(body).toEqual({
			mode: 'manual',
			logic_rule_operations: [{ op: 'update', rule_id: 'rule_a', changes: expected }],
		});
	});
	it.each([
		{ ruleFields: [] },
		{ ruleFields: ['unknown'] },
		{ ruleFields: ['values'], value: [] },
		{ ruleFields: ['action'], ruleAction: 'skip-to', targetQuestionId: '' },
	])('rejects incomplete selections %j', async (row) => {
		await expect(
			build({ logicChanges: { change: [{ edit: 'update', ruleId: 'rule_a', ...row }] } }),
		).rejects.toThrow();
	});
});

it.each([false, true])(
	'resolves value choices from the rule or explicitly selected source (%s)',
	async (changeQuestion) => {
		const params: Record<string, unknown> = {
			surveyId: '3f8d4b21-7a95-4c6e-89b1-2d5e7f1c9a34',
			'&ruleId': 'rule_a',
			'&ruleFields': changeQuestion ? ['question', 'values'] : ['values'],
			'&questionId': 'q_new',
		};
		const request = vi.fn(async () => ({
			ok: true,
			data: {
				draft: {
					logic_rules: [{ rule_id: 'rule_a', question_id: 'q_old' }],
					questions: [
						{ question_id: 'q_old', options: [{ option_id: 'opt_old', label: 'Old' }] },
						{ question_id: 'q_new', options: [{ option_id: 'opt_new', label: 'New' }] },
					],
				},
			},
		}));
		const ctx = {
			getNodeParameter: (_name: string, fallback: unknown) => fallback,
			getCurrentNodeParameter: (name: string) => params[name],
			getNode: () => ({ name: 'Survey' }),
			getCredentials: async () => ({ apiKey: 'test' }),
			helpers: { httpRequestWithAuthentication: request },
		};
		expect(await getBuilderRuleOptions.call(ctx as never)).toEqual([
			{ name: changeQuestion ? '1. New' : '1. Old', value: changeQuestion ? 'opt_new' : 'opt_old' },
		]);
		expect(request).toHaveBeenCalledTimes(1);
	},
);

describe('resource picker', () => {
	it('offers Survey and Response only; the other edits live in the Update builder', () => {
		const resources = description.properties.filter((field) => field.name === 'resource');
		expect(resources).toHaveLength(1);
		expect(
			resources[0].options?.map((option) => ('value' in option ? option.value : undefined)),
		).toEqual(['response', 'survey']);
	});

	it('opens a Survey Update on the builder', () => {
		expect(context({}).getNodeParameter('editInput')).toBe('builder');
	});
});
