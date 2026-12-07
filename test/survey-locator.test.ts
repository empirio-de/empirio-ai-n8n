import type { IHttpRequestOptions, INodeProperties, PreSendAction } from 'n8n-workflow';
import { describe, expect, it } from 'vitest';

import { EmpirioAi } from '../nodes/EmpirioAi/EmpirioAi.node';
import { searchSurveys } from '../nodes/EmpirioAi/SurveyLocator';
import { createMockContext, visibleFields } from './helpers';

/**
 * The survey ID is interpolated into the path of all but two operations, so an
 * empty one does not fail — it addresses the collection instead. `PATCH
 * /surveys/` collapses onto `/surveys` and answers *"Method not allowed"*;
 * `GET /surveys/` is the survey list, so a read meant for one survey comes back
 * green carrying every survey the account owns. Neither answer mentions the
 * field that was empty.
 *
 * The locator's `required: true` covers the empty field. What it cannot see is
 * an expression that resolves to nothing, which is what these pin.
 */

const { properties } = new EmpirioAi().description;

it('loads every survey dropdown page using total_count', async () => {
	const surveys = Array.from({ length: 101 }, (_, index) => ({
		id: `survey-${index}`,
		title: `Survey ${index}`,
		is_published: true,
	}));
	const { context, requests } = createMockContext({
		respond: ({ options }) => ({
			ok: true,
			data: {
				surveys: surveys.slice(Number(options.qs?.offset), Number(options.qs?.offset) + 100),
				total_count: surveys.length,
			},
		}),
	});
	const result = await searchSurveys.call(context);
	expect(result.results).toHaveLength(101);
	expect(requests.map(({ options }) => options.qs?.offset)).toEqual([0, 100]);
});

/** The `Survey` locator as it is displayed for one operation. */
function surveyLocatorField(parameters: Record<string, unknown>): INodeProperties {
	const found = visibleFields(properties, parameters).filter((field) => field.name === 'surveyId');

	expect(found, `no Survey field displayed for ${JSON.stringify(parameters)}`).toHaveLength(1);

	return found[0];
}

/** The guard the locator runs before the request is built. */
function surveyGuard(parameters: Record<string, unknown>): PreSendAction {
	const preSend = (surveyLocatorField(parameters).routing?.send?.preSend ?? []) as PreSendAction[];

	expect(preSend, `the Survey field for ${JSON.stringify(parameters)} guards nothing`).toHaveLength(
		1,
	);

	return preSend[0];
}

function contextWith(surveyId: unknown) {
	return {
		getNodeParameter: (name: string, fallback?: unknown) =>
			name === 'surveyId' ? surveyId : fallback,
		getNode: () => ({ name: 'empirio.ai' }),
	};
}

async function runGuard(parameters: Record<string, unknown>, surveyId: unknown) {
	return (await surveyGuard(parameters).call(
		contextWith(surveyId) as never,
		{
			url: '',
		} as never,
	)) as IHttpRequestOptions;
}

/** Every operation that puts the survey ID in its request path. */
const PATH_OPERATIONS: Array<[string, string]> = [
	['survey', 'delete'],
	['survey', 'duplicate'],
	['survey', 'get'],
	['survey', 'getStats'],
	['survey', 'publish'],
	['survey', 'revertDraft'],
	['survey', 'unpublish'],
	['survey', 'update'],
	['response', 'delete'],
	['response', 'exportCharts'],
	['response', 'exportResponses'],
	['response', 'getAggregates'],
	['response', 'getAll'],
	['response', 'getCrosstab'],
];

describe('survey locator guard', () => {
	it('guards every operation that puts the survey in the path', () => {
		for (const [resource, operation] of PATH_OPERATIONS) {
			expect(surveyGuard({ resource, operation })).toBeTypeOf('function');
		}
	});

	it('is not attached where there is no survey in the path', () => {
		for (const operation of ['create', 'getAll']) {
			expect(
				visibleFields(properties, { resource: 'survey', operation }).map((field) => field.name),
			).not.toContain('surveyId');
		}
	});

	it('refuses a locator whose expression resolved to nothing', async () => {
		const write = { resource: 'survey', operation: 'update' };

		await expect(runGuard(write, { __rl: true, mode: 'id', value: undefined })).rejects.toThrow(
			/needs a survey/,
		);
		await expect(runGuard(write, { __rl: true, mode: 'id', value: null })).rejects.toThrow(
			/needs a survey/,
		);
		await expect(runGuard(write, { __rl: true, mode: 'id', value: '' })).rejects.toThrow(
			/needs a survey/,
		);
		await expect(runGuard(write, { __rl: true, mode: 'id', value: '   ' })).rejects.toThrow(
			/needs a survey/,
		);
	});

	it('refuses an empty locator on a read as well, where the API would answer the whole list', async () => {
		await expect(
			runGuard({ resource: 'survey', operation: 'get' }, { __rl: true, mode: 'id', value: '' }),
		).rejects.toThrow(/needs a survey/);
		await expect(
			runGuard(
				{ resource: 'response', operation: 'getAll' },
				{ __rl: true, mode: 'id', value: '' },
			),
		).rejects.toThrow(/needs a survey/);
	});

	it('refuses a parameter stored as a bare empty string', async () => {
		await expect(runGuard({ resource: 'survey', operation: 'update' }, '')).rejects.toThrow(
			/needs a survey/,
		);
		await expect(runGuard({ resource: 'survey', operation: 'update' }, null)).rejects.toThrow(
			/needs a survey/,
		);
	});

	it('lets a filled locator through untouched', async () => {
		const request = await runGuard(
			{ resource: 'survey', operation: 'update' },
			{ __rl: true, mode: 'id', value: '3f8d4b21-7a95-4c6e-89b1-2d5e7f1c9a34' },
		);

		expect(request).toEqual({ url: '' });
	});

	it('refuses an ID that carries a path separator, in either encoding', async () => {
		// The escape the platform cannot undo: its proxy decodes `%2F` into a
		// real separator before any server code runs, so both shapes would be
		// answered by `responses_list` instead of the operation named here.
		const escaped = '3f8d4b21-7a95-4c6e-89b1-2d5e7f1c9a34/responses';
		await expect(
			runGuard({ resource: 'survey', operation: 'get' }, { __rl: true, mode: 'id', value: escaped }),
		).rejects.toThrow(/single path segment/);
		await expect(
			runGuard(
				{ resource: 'survey', operation: 'get' },
				{ __rl: true, mode: 'id', value: '3f8d4b21-7a95-4c6e-89b1-2d5e7f1c9a34%2Fresponses' },
			),
		).rejects.toThrow(/single path segment/);
		// Also when the workflow stores the parameter as a bare string, which
		// carries no mode to exempt it.
		await expect(
			runGuard({ resource: 'survey', operation: 'get' }, escaped),
		).rejects.toThrow(/single path segment/);
	});

	it('lets a URL-mode locator through, since the path extracts the ID from it', async () => {
		await expect(
			runGuard(
				{ resource: 'survey', operation: 'update' },
				{
					__rl: true,
					mode: 'url',
					value: 'https://www.empirio.ai/s/3f8d4b21-7a95-4c6e-89b1-2d5e7f1c9a34',
				},
			),
		).resolves.toBeDefined();
	});
});

/**
 * The editor reloads a dropdown when the values its `loadOptionsDependsOn`
 * names, joined into one string, change. The locator's value is an object, so
 * a bare `surveyId` always joined to `[object Object]` and switching surveys
 * left the previous survey's questions in every dropdown. Walks the whole
 * description, fixedCollection rows included, so a new field cannot slip back.
 */
describe('dropdowns loaded per survey', () => {
	const GLOBAL_LOADERS = new Set(['getFolders', 'getFolderFilters', 'getTimeZones']);

	function loadedFields(fields: readonly unknown[]): INodeProperties[] {
		return fields.flatMap((entry) => {
			const field = entry as INodeProperties & { values?: unknown[] };
			const nested = [...((field.options as unknown[]) ?? []), ...(field.values ?? [])];
			const own = field.typeOptions?.loadOptionsMethod ? [field] : [];
			return [...own, ...loadedFields(nested)];
		});
	}

	const perSurvey = loadedFields(properties).filter(
		(field) => !GLOBAL_LOADERS.has(String(field.typeOptions?.loadOptionsMethod)),
	);

	it('finds the dropdowns', () => {
		expect(perSurvey.length).toBeGreaterThan(20);
	});

	it('makes every one of them reload when the selected survey changes', () => {
		for (const field of perSurvey) {
			const dependsOn = field.typeOptions?.loadOptionsDependsOn ?? [];
			expect(dependsOn, field.name).toContain('surveyId.value');
			expect(dependsOn, field.name).not.toContain('surveyId');
		}
	});
});
