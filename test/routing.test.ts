import { describe, expect, it, vi } from 'vitest';

import { EmpirioAi } from '../nodes/EmpirioAi/EmpirioAi.node';
import { getOffsetPaginator } from '../nodes/EmpirioAi/Pagination';
import {
	applySurveyOutputSelection,
	buildQuestionsIntoBody,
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

describe('buildQuestionsIntoBody', () => {
	/** A context whose `getNodeParameter` serves the builder parameters. */
	function builderContext(entries: unknown[], overrides: Record<string, unknown> = {}) {
		const parameters: Record<string, unknown> = {
			questionInput: 'builder',
			questionsBuilder: { question: entries },
			questions: '',
			...overrides,
		};
		return {
			getNodeParameter: (name: string, fallback?: unknown) =>
				name in parameters ? parameters[name] : fallback,
			getNode: () => ({ name: 'empirio.ai' }),
		};
	}

	const call = async (context: unknown, body: Record<string, unknown> = { mode: 'manual' }) =>
		await buildQuestionsIntoBody.call(context as never, { body } as never);

	it('never sends `min`, which the API assigns itself', async () => {
		// The API rejects the key outright — "min is assigned by the server and
		// must not be sent" (server/_shared/question-schema.ts). The node used to
		// helpfully send the 1 the server would have chosen anyway, which failed
		// the whole create for every rating and scale question.
		const context = builderContext([
			{ type: 'rating', question: 'How was it?', max: 5 },
			{ type: 'scale', question: 'How likely?', max: 10 },
		]);

		const request = await call(context);
		const questions = (request.body as { questions: Record<string, unknown>[] }).questions;

		expect(questions).toHaveLength(2);
		for (const question of questions) {
			expect(question).not.toHaveProperty('min');
		}
	});

	it('sends only the fields the chosen type supports', async () => {
		// Every entry carries a `max` of 5 and an empty option list whether or not
		// the type takes them; the API answers 400 for the ones it does not.
		const options = await call(
			builderContext([
				{
					type: 'text',
					question: 'Your name?',
					required: true,
					max: 5,
					answerOptions: { entry: [{ label: 'stray' }] },
					scaleLabelMin: 'Not at all',
				},
			]),
		);

		expect((options.body as Record<string, unknown>).questions).toEqual([
			{ type: 'text', question: 'Your name?', required: true },
		]);
	});

	it('turns the option list into plain labels and keeps the choice fields', async () => {
		const options = await call(
			builderContext([
				{
					type: 'single-choice',
					question: 'Which channel?',
					answerOptions: { entry: [{ label: 'Email' }, { label: ' Phone ' }, { label: '  ' }] },
					allowOther: true,
					randomizeOptions: true,
				},
			]),
		);

		expect((options.body as Record<string, unknown>).questions).toEqual([
			{
				type: 'single-choice',
				question: 'Which channel?',
				options: ['Email', 'Phone'],
				allowOther: true,
				randomizeOptions: true,
			},
		]);
	});

	it('sends max but never min, for a star rating as for thumbs', async () => {
		// `min` used to be filled in with the 1 the server would have picked. The
		// server now rejects the key outright, so sending it failed the create.
		const rating = await call(
			builderContext([{ type: 'rating', question: 'How was it?', max: 5 }]),
		);
		expect((rating.body as Record<string, unknown>).questions).toEqual([
			{ type: 'rating', question: 'How was it?', max: 5 },
		]);

		const thumbs = await call(builderContext([{ type: 'thumbs', question: 'Helpful?', max: 2 }]));
		expect((thumbs.body as Record<string, unknown>).questions).toEqual([
			{ type: 'thumbs', question: 'Helpful?', max: 2 },
		]);
	});

	it('carries scale labels only on a number rating', async () => {
		const scale = await call(
			builderContext([
				{ type: 'scale', question: 'Confidence?', max: 10, scaleLabelMin: 'Low', scaleLabelMax: 'High' },
			]),
		);
		expect((scale.body as Record<string, unknown>).questions).toEqual([
			{
				type: 'scale',
				question: 'Confidence?',
				max: 10,
				// `scaleLabels.min` is the label text and stays; the numeric `min`
				// is the one the server refuses to accept.
				scaleLabels: { min: 'Low', max: 'High' },
			},
		]);
	});

	it('puts text-rating labels into matrixColumns, not options', async () => {
		const options = await call(
			builderContext([
				{
					type: 'text-rating',
					question: 'Rate the support',
					matrixColumns: { entry: [{ label: 'Poor' }, { label: 'Great' }] },
					answerOptions: { entry: [{ label: 'ignored' }] },
				},
			]),
		);

		expect((options.body as Record<string, unknown>).questions).toEqual([
			{ type: 'text-rating', question: 'Rate the support', matrixColumns: ['Poor', 'Great'] },
		]);
	});

	it('refuses a choice question with a single option, naming it', async () => {
		await expect(
			call(
				builderContext([
					{ type: 'dropdown', question: 'Team?', answerOptions: { entry: [{ label: 'Sales' }] } },
				]),
			),
		).rejects.toThrow(/Question 1 \(Dropdown\).*two answer options/);
	});

	it('refuses a question without text', async () => {
		await expect(call(builderContext([{ type: 'text', question: '  ' }]))).rejects.toThrow(
			/needs question text/,
		);
	});

	it('sends the raw array when the input is set to JSON', async () => {
		const options = await call(
			builderContext([], {
				questionInput: 'json',
				questions: '[{"type":"text","question":"From JSON"}]',
			}),
		);

		expect((options.body as Record<string, unknown>).questions).toEqual([
			{ type: 'text', question: 'From JSON' },
		]);
	});

	it('asks for a question when neither input holds anything', async () => {
		await expect(call(builderContext([]))).rejects.toThrow(/at least one question/);
	});
});
