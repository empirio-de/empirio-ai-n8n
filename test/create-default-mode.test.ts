import {
	NodeHelpers,
	type IDataObject,
	type IHttpRequestOptions,
	type INodeProperties,
} from 'n8n-workflow';
import { describe, expect, it } from 'vitest';

import { EmpirioAi } from '../nodes/EmpirioAi/EmpirioAi.node';
import { buildQuestionsIntoBody } from '../nodes/EmpirioAi/QuestionTransformer';
import { createMockContext } from './helpers';

const description = new EmpirioAi().description;
const settingsTab = (
	description.properties.find((field) => field.name === 'additionalFields')!
		.options as INodeProperties[]
).find((field) => field.name === 'settings')!;

/** Apply n8n's real parameter defaults to a saved Create node, then run its preSends. */
async function create(surveyMode?: string): Promise<IDataObject> {
	const stored = {
		resource: 'survey',
		operation: 'create',
		mode: 'manual',
		questionInput: 'builder',
		questionsBuilder: {
			question: [
				{
					type: 'single-choice',
					question: 'Pick one',
					options: { entry: [{ label: 'A' }, { label: 'B' }] },
					scoreQuestion: false,
				},
			],
		},
		additionalFields: {
			settings: {
				general: { title: 'Default builder mode' },
				...(surveyMode === undefined ? {} : { mode: { surveyMode } }),
			},
		},
	};
	const parameters = NodeHelpers.getNodeParameters(
		description.properties,
		stored,
		true,
		false,
		{ typeVersion: 1 },
		description,
	);
	const { context } = createMockContext({ parameters: parameters ?? {} });
	let request: IHttpRequestOptions = { url: '', body: {} };
	request = await buildQuestionsIntoBody.call(context, request);
	for (const action of settingsTab.routing!.send!.preSend!)
		request = await action.call(context, request);
	return request.body as IDataObject;
}

describe('Create builder Survey Mode defaults', () => {
	it.each([undefined])('accepts the mode %p and omits settings.mode.survey_mode', async (mode) => {
		const body = await create(mode);
		expect(body.settings).toEqual({ general: { title: 'Default builder mode' } });
		expect(body.questions).toEqual([
			{
				type: 'single-choice',
				question: 'Pick one',
				options: ['A', 'B'],
			},
		]);
	});

	it.each(['survey', 'quiz', 'live'])(
		'retains explicit %s mode and scoring semantics',
		async (mode) => {
			const body = await create(mode);
			expect(body.settings).toEqual({ mode: { survey_mode: mode }, general: { title: 'Default builder mode' } });
			const question = (body.questions as IDataObject[])[0];
			if (mode === 'quiz') expect(question.scoring).toEqual({ enabled: false });
			else expect(question).not.toHaveProperty('scoring');
		},
	);

	it('still rejects unknown modes at the builder boundary', async () => {
		const { context } = createMockContext({
			parameters: {
				additionalFields: { settings: { mode: { surveyMode: 'unknown' } } },
				questionsBuilder: { question: [{ type: 'text', question: 'Pick one' }] },
			},
		});
		await expect(buildQuestionsIntoBody.call(context, { url: '' })).rejects.toThrow(/Survey Mode/);
	});
});
