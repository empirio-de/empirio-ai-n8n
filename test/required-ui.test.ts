import { describe, expect, it } from 'vitest';
import { NodeHelpers, type INode } from 'n8n-workflow';
import { questionEntryFields } from '../nodes/EmpirioAi/QuestionBuilder';
import { requireTitleInManualMode } from '../nodes/EmpirioAi/SurveyBody';
import { createMockContext } from './helpers';
import { EmpirioAi } from '../nodes/EmpirioAi/EmpirioAi.node';

const description = new EmpirioAi().description;
function issues(parameters: INode['parameters']) {
	const node: INode = {
		id: 'test',
		name: 'test',
		type: 'empirioAi',
		typeVersion: 1,
		position: [0, 0],
		parameters,
	};
	return (
		NodeHelpers.getNodeParametersIssues(description.properties, node, description)?.parameters ?? {}
	);
}
const manual = {
	resource: 'survey',
	operation: 'create',
	mode: 'manual',
	questionInput: 'builder',
	additionalFields: { settings: { general: { title: 'Test' } } },
};

describe('n8n editor validation', () => {
	it('guards an empty canonical manual title and keeps the AI prompt required', async () => {
		// n8n does not validate a collection leaf against its full nested path. The
		// preSend guard is authoritative when the optional Settings group is absent.
		const { context } = createMockContext({
			parameters: { ...manual, additionalFields: { settings: { general: { title: '' } } } },
		});
		await expect(requireTitleInManualMode.call(context, { url: '' })).rejects.toThrow(
			/needs a title/,
		);
		expect(
			issues({ ...manual, mode: 'ai', additionalFields: {}, aiPrompt: 'A survey' }),
		).not.toHaveProperty('title');
		expect(issues({ ...manual, mode: 'ai', aiPrompt: '' })).toHaveProperty('aiPrompt');
	});
	it('requires at least one question in the builder', () => {
		expect(issues({ ...manual, questionsBuilder: {} })).toHaveProperty('questionsBuilder');
		expect(
			issues({
				...manual,
				questionsBuilder: { question: [{ type: 'text', question: 'Comment' }] },
			}),
		).not.toHaveProperty('questionsBuilder');
	});
	it('flags wording inside the question builder', () => {
		const result = issues({
			...manual,
			questionsBuilder: { question: [{ type: 'single-choice', question: '', options: {} }] },
		});
		expect(result).toHaveProperty('question');
	});
	it('marks required lists and validates each label in its own row context', () => {
		const options = questionEntryFields.find((field) => field.name === 'options')!;
		expect(options.required).toBe(true);
		const label = (options.options![0] as { values: typeof questionEntryFields }).values[0];
		expect(
			NodeHelpers.getParameterIssues(label, { label: '' }, '', undefined, undefined).parameters,
		).toHaveProperty('label');
		expect(
			NodeHelpers.getParameterIssues(label, { label: 'Yes' }, '', undefined, undefined).parameters,
		).toBeUndefined();
	});
	it('does not require hidden choice inputs on text questions', () => {
		expect(
			issues({
				...manual,
				questionsBuilder: { question: [{ type: 'text', question: 'Comment', required: false }] },
			}),
		).not.toHaveProperty('options');
	});
	it('does not require question wording for an update that only changes a subtitle', () => {
		const result = issues({
			resource: 'survey',
			operation: 'update',
			mode: 'manual',
			editInput: 'builder',
			surveyId: { mode: 'id', value: '11111111-1111-4111-8111-111111111111' },
			questionOperations: {
				change: [{ op: 'update', questionId: 'q_1', updateFields: { subtitle: 'Detail' } }],
			},
		});
		expect(result).not.toHaveProperty('question');
		expect(result).not.toHaveProperty('type');
	});
});

/** The real workflow engine validates the entire normalized node before any preSend. */
describe('saved canonical nodes pass actual n8n issue validation', () => {
	const surveyId = { __rl: true, mode: 'id', value: '11111111-1111-4111-8111-111111111111' };
	it.each([
		[
			'canonical create',
			{
				resource: 'survey',
				operation: 'create',
				mode: 'manual',
				questionInput: 'json',
				questions: '[{"type":"text","question":"Comment?"}]',
				additionalFields: { settings: { general: { title: 'Canonical title' } } },
			},
		],
		[
			'canonical update',
			{
				resource: 'survey',
				operation: 'update',
				mode: 'manual',
				surveyId,
				editInput: 'json',
				updateFields: { settings: { general: { title: 'Changed title' } } },
			},
		],
	] as const)('%s does not report a missing root Title', (_label, stored) => {
		const normalized = NodeHelpers.getNodeParameters(
			description.properties,
			stored,
			true,
			false,
			{ typeVersion: 1 },
			description,
		)!;
		expect(issues(normalized)).toEqual({});
	});
});
