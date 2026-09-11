import { describe, expect, it } from 'vitest';
import { NodeHelpers, type INode } from 'n8n-workflow';
import { questionEntryFields } from '../nodes/EmpirioAi/QuestionBuilder';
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
	title: 'Test',
};

describe('n8n editor validation', () => {
	it('flags an empty manual title, but does not require a generated title', () => {
		expect(issues({ ...manual, title: '' })).toHaveProperty('title');
		expect(issues({ ...manual, mode: 'ai', title: '', aiPrompt: 'A survey' })).not.toHaveProperty(
			'title',
		);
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
			questionsBuilder: { question: [{ type: 'single-choice', question: '', answerOptions: {} }] },
		});
		expect(result).toHaveProperty('question');
	});
	it('marks required lists and validates each label in its own row context', () => {
		const options = questionEntryFields.find((field) => field.name === 'answerOptions')!;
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
		).not.toHaveProperty('answerOptions');
	});
	it('does not require question wording for an update that only changes a subtitle', () => {
		const result = issues({
			resource: 'survey',
			operation: 'update',
			mode: 'manual',
			editInput: 'builder',
			surveyId: { mode: 'id', value: '11111111-1111-4111-8111-111111111111' },
			questionChanges: {
				change: [{ edit: 'update', questionId: 'q_1', updateFields: { subtitle: 'Detail' } }],
			},
		});
		expect(result).not.toHaveProperty('question');
		expect(result).not.toHaveProperty('type');
	});
});
