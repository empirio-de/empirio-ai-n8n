import { describe, expect, it, vi } from 'vitest';

import { EmpirioAi } from '../nodes/EmpirioAi/EmpirioAi.node';
import { getOffsetPaginator } from '../nodes/EmpirioAi/Pagination';
import {
	applySurveyOutputSelection,
	parseJsonIntoBody,
	setIdempotencyKey,
} from '../nodes/EmpirioAi/GenericFunctions';
import { findOperation, resolveRequest, visibleFields } from './helpers';

const SURVEY_ID = '3f8d4b21-7a95-4c6e-89b1-2d5e7f1c9a34';

const { properties } = new EmpirioAi().description;

/** Collect the `routing.send` mapping of every field visible for a parameter set. */
function sendMapping(parameters: Record<string, unknown>) {
	return visibleFields(properties, parameters)
		.filter((field) => field.routing?.send?.property !== undefined)
		.map((field) => ({
			name: field.name,
			type: field.routing?.send?.type,
			property: field.routing?.send?.property,
		}));
}

describe('node description', () => {
	it('declares both credentials, one per authentication method', () => {
		expect(new EmpirioAi().description.credentials).toEqual([
			{ name: 'empirioAiApi', required: true, displayOptions: { show: { authentication: ['apiKey'] } } },
			{
				name: 'empirioAiOAuth2Api',
				required: true,
				displayOptions: { show: { authentication: ['oAuth2'] } },
			},
		]);
	});

	it('resolves the base URL from the selected credential', () => {
		expect(new EmpirioAi().description.requestDefaults?.baseURL).toBe('={{ $credentials.baseUrl }}');
	});
});

describe('survey routing', () => {
	it('addresses a single survey by its resource locator value', () => {
		expect(resolveRequest(properties, 'survey', 'get', { surveyId: SURVEY_ID })).toEqual({
			method: 'GET',
			url: `/surveys/${SURVEY_ID}`,
		});
		expect(resolveRequest(properties, 'survey', 'update', { surveyId: SURVEY_ID })).toEqual({
			method: 'PATCH',
			url: `/surveys/${SURVEY_ID}`,
		});
		expect(resolveRequest(properties, 'survey', 'publish', { surveyId: SURVEY_ID })).toEqual({
			method: 'POST',
			url: `/surveys/${SURVEY_ID}/publish`,
		});
		expect(resolveRequest(properties, 'survey', 'unpublish', { surveyId: SURVEY_ID })).toEqual({
			method: 'POST',
			url: `/surveys/${SURVEY_ID}/unpublish`,
		});
		expect(resolveRequest(properties, 'survey', 'duplicate', { surveyId: SURVEY_ID })).toEqual({
			method: 'POST',
			url: `/surveys/${SURVEY_ID}/duplicate`,
		});
	});

	it('creates and lists surveys on the collection endpoint', () => {
		expect(resolveRequest(properties, 'survey', 'create')).toEqual({
			method: 'POST',
			url: '/surveys',
		});
		expect(resolveRequest(properties, 'survey', 'getAll')).toEqual({
			method: 'GET',
			url: '/surveys',
		});
	});

	it('unwraps the REST envelope on every single-survey read and write', () => {
		for (const operation of ['create', 'duplicate', 'publish', 'unpublish', 'update']) {
			expect(findOperation(properties, 'survey', operation).routing?.output?.postReceive).toEqual([
				{ type: 'rootProperty', properties: { property: 'data' } },
			]);
		}
	});

	// `get` unwraps the same way but then shapes the payload for the Output
	// parameter, so the unwrap has to stay first: the selection operates on the
	// survey object, not on the envelope around it.
	it('unwraps before shaping the survey output', () => {
		expect(findOperation(properties, 'survey', 'get').routing?.output?.postReceive).toEqual([
			{ type: 'rootProperty', properties: { property: 'data' } },
			applySurveyOutputSelection,
		]);
	});

	it('reports a deletion as { deleted: true }', () => {
		const operation = findOperation(properties, 'survey', 'delete');

		expect(operation.routing?.request?.method).toBe('DELETE');
		expect(operation.routing?.output?.postReceive).toEqual([
			{ type: 'set', properties: { value: '={{ { "deleted": true } }}' } },
		]);
	});

	it('sends an idempotency key on every write and on no read', () => {
		const writes = ['create', 'delete', 'duplicate', 'publish', 'unpublish', 'update'];
		const reads = ['get', 'getAll'];

		for (const operation of writes) {
			expect(findOperation(properties, 'survey', operation).routing?.send?.preSend).toContain(
				setIdempotencyKey,
			);
		}
		for (const operation of reads) {
			expect(findOperation(properties, 'survey', operation).routing?.send?.preSend).toBeUndefined();
		}
	});

	it('paginates the survey list', () => {
		const operation = findOperation(properties, 'survey', 'getAll');

		expect(operation.routing?.send?.paginate).toBe(true);
		expect(typeof operation.routing?.operations?.pagination).toBe('function');
	});

	it('maps the manual create fields onto the request body', () => {
		expect(sendMapping({ resource: 'survey', operation: 'create', mode: 'manual' })).toEqual([
			{ name: 'mode', type: 'body', property: 'mode' },
			{ name: 'title', type: 'body', property: 'metadata.title' },
		]);
	});

	it('shows the prompt instead of the questions in AI mode', () => {
		const aiFields = visibleFields(properties, {
			resource: 'survey',
			operation: 'create',
			mode: 'ai',
		}).map((field) => field.name);

		expect(aiFields).toContain('aiPrompt');
		expect(aiFields).not.toContain('questions');
	});

	it('only offers the limit field while Return All is off', () => {
		const limited = visibleFields(properties, {
			resource: 'survey',
			operation: 'getAll',
			returnAll: false,
		}).map((field) => field.name);
		const all = visibleFields(properties, {
			resource: 'survey',
			operation: 'getAll',
			returnAll: true,
		}).map((field) => field.name);

		expect(limited).toContain('limit');
		expect(all).not.toContain('limit');
	});
});

describe('response routing', () => {
	it('addresses the response endpoints of a survey', () => {
		expect(resolveRequest(properties, 'response', 'getAll', { surveyId: SURVEY_ID })).toEqual({
			method: 'GET',
			url: `/surveys/${SURVEY_ID}/responses`,
		});
		expect(resolveRequest(properties, 'response', 'getAggregates', { surveyId: SURVEY_ID })).toEqual(
			{ method: 'GET', url: `/surveys/${SURVEY_ID}/responses/aggregates` },
		);
		expect(resolveRequest(properties, 'response', 'getCrosstab', { surveyId: SURVEY_ID })).toEqual({
			method: 'GET',
			url: `/surveys/${SURVEY_ID}/responses/crosstab`,
		});
		expect(resolveRequest(properties, 'survey', 'getQuestions', { surveyId: SURVEY_ID })).toEqual({
			method: 'GET',
			url: `/surveys/${SURVEY_ID}/responses/questions`,
		});
		expect(resolveRequest(properties, 'survey', 'getStats', { surveyId: SURVEY_ID })).toEqual({
			method: 'GET',
			url: `/surveys/${SURVEY_ID}/responses/stats`,
		});
	});

	it('routes the export to the endpoint of the selected export type', () => {
		expect(
			resolveRequest(properties, 'response', 'export', {
				surveyId: SURVEY_ID,
				exportType: 'responses',
			}),
		).toEqual({ method: 'POST', url: `/surveys/${SURVEY_ID}/responses/export/responses` });
		expect(
			resolveRequest(properties, 'response', 'export', {
				surveyId: SURVEY_ID,
				exportType: 'charts',
			}),
		).toEqual({ method: 'POST', url: `/surveys/${SURVEY_ID}/responses/export/charts` });
	});

	it('unwraps the analytics payloads to their own root', () => {
		expect(
			findOperation(properties, 'response', 'getAggregates').routing?.output?.postReceive,
		).toEqual([{ type: 'rootProperty', properties: { property: 'data.aggregates' } }]);
		expect(
			findOperation(properties, 'response', 'getCrosstab').routing?.output?.postReceive,
		).toEqual([{ type: 'rootProperty', properties: { property: 'data.crosstab' } }]);
		expect(
			findOperation(properties, 'survey', 'getQuestions').routing?.output?.postReceive,
		).toEqual([{ type: 'rootProperty', properties: { property: 'data.questions' } }]);
	});

	it('maps the crosstab questions onto the documented query parameters', () => {
		expect(sendMapping({ resource: 'response', operation: 'getCrosstab' })).toEqual([
			{ name: 'questionX', type: 'query', property: 'question_x' },
			{ name: 'questionY', type: 'query', property: 'question_y' },
		]);
	});

	it('offers only the formats the selected export type supports', () => {
		const forCharts = visibleFields(properties, {
			resource: 'response',
			operation: 'export',
			exportType: 'charts',
		}).find((field) => field.name === 'chartFormat');
		const forResponses = visibleFields(properties, {
			resource: 'response',
			operation: 'export',
			exportType: 'responses',
		}).find((field) => field.name === 'responseFormat');

		expect(forCharts?.options?.map((option) => (option as { value: string }).value)).toEqual([
			'chart_json',
			'docx',
			'pdf',
			'pptx',
			'pptx_images',
			'zip_images',
		]);
		expect(forResponses?.options?.map((option) => (option as { value: string }).value)).toEqual([
			'csv',
			'json',
			'spss',
			'xlsx',
		]);
	});

	it('paginates the response list', () => {
		const operation = findOperation(properties, 'response', 'getAll');

		expect(operation.routing?.send?.paginate).toBe(true);
		expect(typeof operation.routing?.operations?.pagination).toBe('function');
	});
});

describe('setIdempotencyKey', () => {
	it('generates a distinct key when the node leaves the field empty', async () => {
		const context = { getNodeParameter: () => '', getNode: () => ({}) };

		const first = await setIdempotencyKey.call(context as never, { headers: {} } as never);
		const second = await setIdempotencyKey.call(context as never, { headers: {} } as never);

		expect(first.headers?.['Idempotency-Key']).not.toBe(second.headers?.['Idempotency-Key']);
	});

	it('uses the key entered in the node, trimmed', async () => {
		const context = { getNodeParameter: () => '  order-4711  ', getNode: () => ({}) };

		const options = await setIdempotencyKey.call(context as never, { headers: {} } as never);

		expect(options.headers?.['Idempotency-Key']).toBe('order-4711');
	});
});

describe('parseJsonIntoBody', () => {
	it('parses the parameter onto the request body', async () => {
		const context = {
			getNodeParameter: () => '[{"type":"text","question":"Your name?"}]',
			getNode: () => ({}),
		};

		const options = await parseJsonIntoBody('questions', 'questions').call(context as never, {
			body: { mode: 'manual' },
		} as never);

		expect(options.body).toEqual({
			mode: 'manual',
			questions: [{ type: 'text', question: 'Your name?' }],
		});
	});

	it('leaves the body alone when the parameter is empty', async () => {
		const context = { getNodeParameter: () => '   ', getNode: () => ({}) };

		const options = await parseJsonIntoBody('questions', 'questions').call(context as never, {
			body: { mode: 'ai' },
		} as never);

		expect(options.body).toEqual({ mode: 'ai' });
	});

	it('names the offending parameter when the JSON is broken', async () => {
		const context = { getNodeParameter: () => '{not json', getNode: () => ({}) };

		await expect(
			parseJsonIntoBody('questions', 'questions').call(context as never, { body: {} } as never),
		).rejects.toThrow(/questions/);
	});
});

describe('getOffsetPaginator', () => {
	function paginationContext(returnAll: boolean, pages: unknown[]) {
		const seen: Array<Record<string, unknown>> = [];
		const makeRoutingRequest = vi.fn(async (requestOptions: { options: { qs: object } }) => {
			seen.push({ ...requestOptions.options.qs });
			return [{ json: pages[seen.length - 1] }];
		});

		return {
			seen,
			makeRoutingRequest,
			context: {
				getNodeParameter: (name: string) => (name === 'returnAll' ? returnAll : undefined),
				makeRoutingRequest,
			},
		};
	}

	it('follows has_more until the API reports the last page', async () => {
		const { context, seen, makeRoutingRequest } = paginationContext(true, [
			{ ok: true, data: { responses: [{ row_no: 1 }, { row_no: 2 }], has_more: true } },
			{ ok: true, data: { responses: [{ row_no: 3 }], has_more: false } },
		]);

		const items = await getOffsetPaginator({ itemsProperty: 'responses', pageSize: 100 }).call(
			context as never,
			{ options: { qs: {} } } as never,
		);

		expect(items.map((item) => item.json)).toEqual([{ row_no: 1 }, { row_no: 2 }, { row_no: 3 }]);
		expect(makeRoutingRequest).toHaveBeenCalledTimes(2);
		expect(seen).toEqual([
			{ offset: 0, limit: 100 },
			{ offset: 2, limit: 100 },
		]);
	});

	it('follows the reported total when the payload has no has_more', async () => {
		const { context, makeRoutingRequest } = paginationContext(true, [
			{ ok: true, data: { surveys: [{ id: 'a' }, { id: 'b' }], total: 3 } },
			{ ok: true, data: { surveys: [{ id: 'c' }], total: 3 } },
		]);

		const items = await getOffsetPaginator({ itemsProperty: 'surveys', pageSize: 2 }).call(
			context as never,
			{ options: { qs: {} } } as never,
		);

		expect(items).toHaveLength(3);
		expect(makeRoutingRequest).toHaveBeenCalledTimes(2);
	});

	it('makes a single request and keeps the requested limit when Return All is off', async () => {
		const { context, seen, makeRoutingRequest } = paginationContext(false, [
			{ ok: true, data: { surveys: [{ id: 'a' }], total: 99 } },
		]);

		const items = await getOffsetPaginator({ itemsProperty: 'surveys', pageSize: 100 }).call(
			context as never,
			{ options: { qs: { limit: 1 } } } as never,
		);

		expect(items).toHaveLength(1);
		expect(makeRoutingRequest).toHaveBeenCalledTimes(1);
		expect(seen).toEqual([{ limit: 1, offset: 0 }]);
	});

	it('stops on an empty page', async () => {
		const { context, makeRoutingRequest } = paginationContext(true, [
			{ ok: true, data: { surveys: [], total: 12 } },
		]);

		const items = await getOffsetPaginator({ itemsProperty: 'surveys', pageSize: 100 }).call(
			context as never,
			{ options: { qs: {} } } as never,
		);

		expect(items).toHaveLength(0);
		expect(makeRoutingRequest).toHaveBeenCalledTimes(1);
	});
});
