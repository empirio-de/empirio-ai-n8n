import { describe, expect, it } from 'vitest';
import type { IN8nHttpFullResponse, INodeExecutionData } from 'n8n-workflow';

import { EmpirioAi } from '../nodes/EmpirioAi/EmpirioAi.node';
import { applySurveyOutputSelection } from '../nodes/EmpirioAi/GenericFunctions';
import { createMockContext, visibleFields } from './helpers';

/**
 * `GET /surveys/{id}` returns 13 fields, which is past the point where n8n's UX
 * guidelines require an `Output` parameter on a node that is usable as an AI
 * tool. Two of those fields are whole trees; handing them to a model by default
 * spends its context on a survey definition it did not ask for.
 */

const FULL_SURVEY = {
	id: '3f8d4b21-7a95-4c6e-89b1-2d5e7f1c9a34',
	title: 'Customer satisfaction',
	description: 'Quarterly run',
	is_published: true,
	access_mode: 'public',
	role: 'owner',
	public_url: 'https://www.empirio.ai/s/3f8d4b21-7a95-4c6e-89b1-2d5e7f1c9a34',
	preview_url: 'https://www.empirio.ai/p/3f8d4b21-7a95-4c6e-89b1-2d5e7f1c9a34',
	has_pending_draft_changes: false,
	created_at: '2026-08-01T09:00:00.000Z',
	updated_at: '2026-08-15T11:30:00.000Z',
	questions: [{ id: 'q1', title: 'How did we do?' }],
	design_settings: { template: 'standard' },
};

const { properties } = new EmpirioAi().description;

async function shape(parameters: Record<string, unknown>) {
	const { context } = createMockContext({ parameters });
	const items: INodeExecutionData[] = [{ json: { ...FULL_SURVEY } }];
	const result = await applySurveyOutputSelection.call(
		context,
		items,
		{} as IN8nHttpFullResponse,
	);
	return Object.keys(result[0].json);
}

describe('survey:get Output parameter', () => {
	it('is offered on get and nowhere else', () => {
		const names = (operation: string) =>
			visibleFields(properties, { resource: 'survey', operation }).map((field) => field.name);

		expect(names('get')).toContain('output');
		for (const operation of ['getAll', 'create', 'update', 'getQuestions', 'getStats']) {
			expect(names(operation)).not.toContain('output');
		}
	});

	it('only offers the field picker for the selected mode', () => {
		const names = (output: string) =>
			visibleFields(properties, { resource: 'survey', operation: 'get', output }).map(
				(field) => field.name,
			);

		expect(names('selected')).toContain('outputFields');
		expect(names('simplified')).not.toContain('outputFields');
		expect(names('raw')).not.toContain('outputFields');
	});

	// The picker must offer every field the endpoint can return, or a user cannot
	// reach one of them at all.
	it('offers every returned field except the always-present ID', () => {
		const picker = visibleFields(properties, {
			resource: 'survey',
			operation: 'get',
			output: 'selected',
		}).find((field) => field.name === 'outputFields');

		const offered = (picker?.options ?? []).map((option) => (option as { value: string }).value);

		expect(offered.sort()).toEqual(
			Object.keys(FULL_SURVEY)
				.filter((key) => key !== 'id')
				.sort(),
		);
	});
});

describe('survey output shaping', () => {
	it('drops only the two heavy trees when simplified', async () => {
		expect(await shape({ output: 'simplified' })).toEqual(
			Object.keys(FULL_SURVEY).filter(
				(key) => key !== 'questions' && key !== 'design_settings',
			),
		);
	});

	it('defaults to simplified when the parameter is absent', async () => {
		expect(await shape({})).not.toContain('questions');
	});

	it('passes everything through when raw', async () => {
		expect(await shape({ output: 'raw' })).toEqual(Object.keys(FULL_SURVEY));
	});

	it('keeps only the chosen fields when selected', async () => {
		expect(await shape({ output: 'selected', outputFields: ['title', 'public_url'] })).toEqual([
			'id',
			'title',
			'public_url',
		]);
	});

	// The guidelines require the identifier to survive the selection, so a later
	// step can still address the record the agent just read.
	it('always keeps the ID, even when it was not chosen', async () => {
		expect(await shape({ output: 'selected', outputFields: ['title'] })).toContain('id');
	});

	it('returns just the ID when nothing was chosen', async () => {
		expect(await shape({ output: 'selected', outputFields: [] })).toEqual(['id']);
	});

	it('ignores a field the endpoint does not return', async () => {
		expect(await shape({ output: 'selected', outputFields: ['title', 'not_a_field'] })).toEqual([
			'id',
			'title',
		]);
	});
});
