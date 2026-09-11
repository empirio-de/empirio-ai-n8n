import type { INodeProperties, PostReceiveAction, PreSendAction } from 'n8n-workflow';
import { describe, expect, it, vi } from 'vitest';

import { EmpirioAi } from '../nodes/EmpirioAi/EmpirioAi.node';
import { getOffsetPaginator } from '../nodes/EmpirioAi/Pagination';
import {
	buildQuestionsIntoBody,
	parseJsonIntoBody,
	rejectAscendingWithIncomplete,
	setAiTitleIntoBody,
	setIdempotencyKey,
} from '../nodes/EmpirioAi/GenericFunctions';
import { findOperation, operationValues, resolveRequest, visibleFields } from './helpers';

const SURVEY_ID = '3f8d4b21-7a95-4c6e-89b1-2d5e7f1c9a34';

const { properties } = new EmpirioAi().description;

/**
 * A context serving node parameters by their full path, as n8n does.
 *
 * `stored` models what `rawExpressions` returns — the value as saved on the
 * node, so an `=`-prefixed template where the author wrote an expression. It
 * defaults to `parameters`, which is right for every literal value; a case that
 * needs the two to differ (an expression resolving to `null`, say) passes both.
 */
function parameterContext(
	parameters: Record<string, unknown>,
	stored: Record<string, unknown> = parameters,
) {
	return {
		getNodeParameter: (
			name: string,
			fallback?: unknown,
			options?: { rawExpressions?: boolean },
		) => {
			const source = options?.rawExpressions === true ? stored : parameters;
			return name in source ? source[name] : fallback;
		},
		getNode: () => ({ name: 'empirio.ai' }),
	};
}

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
	it('declares each credential for its authentication method', () => {
		expect(new EmpirioAi().description.credentials).toEqual([
			{ name: 'empirioAiOAuth2AutoApi', required: true, displayOptions: { show: { authentication: ['oAuth2Auto'] } } },
			{
				name: 'empirioAiApi',
				required: true,
				displayOptions: { show: { authentication: ['apiKey'] } },
			},
			{
				name: 'empirioAiOAuth2Api',
				required: true,
				displayOptions: { show: { authentication: ['oAuth2'] } },
			},
		]);
	});

	it('identifies declarative requests for admin reporting', () => {
		expect(new EmpirioAi().description.requestDefaults?.headers).toMatchObject({
			'X-Empirio-Client': 'n8n',
		});
	});

	it('resolves the base URL from the selected credential', () => {
		expect(new EmpirioAi().description.requestDefaults?.baseURL).toBe(
			'={{ $credentials.baseUrl }}',
		);
	});

	it('documents the shared Survey Get and response-analysis semantics', () => {
		const surveyGet = String(findOperation(properties, 'survey', 'get').description ?? '');
		const aggregates = String(
			findOperation(properties, 'response', 'getAggregates').description ?? '',
		);
		const chartExport = String(
			findOperation(properties, 'response', 'exportCharts').description ?? '',
		);
		const publish = String(findOperation(properties, 'survey', 'publish').description ?? '');

		expect(surveyGet).toMatch(/pending.*master-locale.*placeholder/i);
		expect(surveyGet).toMatch(/plan_gate\.status.*clear.*blocked.*unresolved/i);
		expect(publish).toMatch(/plan_features_exceeded.*Get first/i);
		expect(aggregates).toMatch(/sparse.*omitting zero-count/i);
		expect(aggregates).toMatch(/respondents.*exceed 100%.*totalSelections/i);
		expect(chartExport).toMatch(/complete configured.*count 0/i);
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

	/**
	 * Derived from the operations that exist, not from a list beside them.
	 *
	 * The list this replaces named five operations and was right about all five;
	 * what it could not do is notice a sixth. Every survey operation now has to
	 * either unwrap the envelope first or be named here with the reason it does
	 * something else — the same "declare it or record why not" shape the
	 * cross-client parity guard uses (`scripts/integration-contract-parity.test.ts`).
	 */
	const UNWRAP_EXCEPTIONS: Record<string, string> = {
		delete: 'The API answers with no payload worth keeping; the node reports `{ deleted: true }`.',
		getAll: 'Paginates a list; the paginator reads the envelope itself.',
	};

	it('unwraps the REST envelope on every single-survey read and write', () => {
		for (const operation of operationValues(properties, 'survey')) {
			if (operation in UNWRAP_EXCEPTIONS) continue;

			expect(
				findOperation(properties, 'survey', operation).routing?.output?.postReceive,
				`survey:${operation} does not unwrap the REST envelope. Give it \`unwrapData\`, or ` +
					'record the reason it does something else in UNWRAP_EXCEPTIONS.',
			).toEqual([{ type: 'rootProperty', properties: { property: 'data' } }]);
		}
	});

	it('records no unwrap exception for an operation that no longer exists', () => {
		const values = operationValues(properties, 'survey');

		expect(
			Object.keys(UNWRAP_EXCEPTIONS).filter((operation) => !values.includes(operation)),
		).toEqual([]);
	});

	it('reports a deletion as { deleted: true }', () => {
		const operation = findOperation(properties, 'survey', 'delete');

		expect(operation.routing?.request?.method).toBe('DELETE');
		expect(operation.routing?.output?.postReceive).toEqual([
			{ type: 'set', properties: { value: '={{ { "deleted": true } }}' } },
		]);
	});

	/**
	 * Also derived. The REST API refuses a write without an `Idempotency-Key`, so
	 * the rule is a property of the HTTP method and not of a list: every survey
	 * operation that is not a `GET` has to attach one.
	 */
	it('sends an idempotency key on every write and on no read', () => {
		for (const operation of operationValues(properties, 'survey')) {
			const routing = findOperation(properties, 'survey', operation).routing;
			const preSend = routing?.send?.preSend;

			if (routing?.request?.method === 'GET') {
				expect(
					preSend,
					`survey:${operation} is a read and must send no idempotency key`,
				).toBeUndefined();
				continue;
			}

			expect(
				preSend ?? [],
				`survey:${operation} is a write and must attach setIdempotencyKey — the API refuses ` +
					'a write without an `Idempotency-Key` header.',
			).toContain(setIdempotencyKey);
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

/**
 * Every `type: 'json'` field of the node, keyed by the path that addresses it,
 * with the body property it has to reach.
 *
 * The paths are written out here rather than read off the description: the
 * preSend under test reads the path the *description* declares, while the
 * context below answers to the path this table declares, so a typo in either
 * one shows up as a missing body property.
 */
// `sample` is a value of the container the field declares. The four page and
// patch fields take an object of keys; the three operation lists take an array
// of entries, and used to accept an object — or a bare `42` — and forward it.
const JSON_BODY_FIELDS = [
	{
		path: 'additionalFields.logicRules',
		displayName: 'Logic Rules',
		property: 'logic_rules',
		sample: [
			{ question_id: 'screening', condition: 'equals', values: ['opt_1'], action: 'end-survey' },
		] as unknown,
	},
	{
		path: 'additionalFields.translations',
		displayName: 'Translations',
		property: 'translations',
		sample: { metadata: { 'en-US': { title: 'Title' } } } as unknown,
	},
	{
		path: 'updateFields.logicRuleOperations',
		displayName: 'Logic Rule Operations',
		property: 'logic_rule_operations',
		sample: [{ op: 'delete', rule_id: 'r1' }] as unknown,
	},
	{
		path: 'updateFields.optionOperations',
		displayName: 'Option Operations',
		property: 'option_operations',
		sample: [{ op: 'delete', option_id: 'opt_1' }] as unknown,
	},
	{
		path: 'updateFields.questionOperations',
		displayName: 'Question Operations',
		property: 'question_operations',
		sample: [{ op: 'delete', question_id: 'q_1' }] as unknown,
	},
	{
		path: 'updateFields.translations',
		displayName: 'Translations',
		property: 'translations',
		sample: { metadata: { 'en-US': { title: 'Survey' } } } as unknown,
	},
	{
		path: 'options.answerFilters',
		displayName: 'Answer Filters',
		property: 'answer_filters',
		sample: [{ question_id: 'q_1', answer: 'opt_1' }] as unknown,
	},
] as const;

/** Collect the JSON fields the node actually declares, collection members included. */
function declaredJsonFields(): Array<{ path: string; field: INodeProperties }> {
	const found: Array<{ path: string; field: INodeProperties }> = [];

	for (const property of properties) {
		if (property.type === 'json') {
			found.push({ path: property.name, field: property });
			continue;
		}
		if (property.type !== 'collection') continue;
		for (const option of (property.options ?? []) as INodeProperties[]) {
			if (option.type === 'json') {
				found.push({ path: `${property.name}.${option.name}`, field: option });
			}
		}
	}

	return found;
}

function jsonField(path: string): INodeProperties {
	const match = declaredJsonFields().find((entry) => entry.path === path);
	if (match === undefined) {
		throw new Error(`No JSON field at "${path}"`);
	}
	return match.field;
}

function preSendOf(path: string): PreSendAction {
	const preSend = jsonField(path).routing?.send?.preSend;
	if (preSend?.length !== 1) {
		throw new Error(`JSON field "${path}" has no single preSend`);
	}
	return preSend[0];
}

describe('JSON fields', () => {
	// A JSON field used to be routed with `value: '={{ JSON.parse($value) }}'`.
	// An expression that throws is not an error in n8n — the property is
	// dropped and the request goes out without it, so a survey update carrying
	// malformed settings applied the title, discarded the settings and reported
	// success. Parsing in a preSend is what makes that failure visible.
	it('covers every JSON field the node declares', () => {
		expect(declaredJsonFields().map((entry) => entry.path)).toEqual([
			// Put on the body by buildQuestionsIntoBody, which reads the builder
			// and the JSON input together and is covered on its own below.
			'questions',
			...JSON_BODY_FIELDS.map((entry) => entry.path),
		]);
	});

	it('parses in a preSend rather than in a send expression', () => {
		for (const { path } of JSON_BODY_FIELDS) {
			const send = jsonField(path).routing?.send;

			expect({ path, value: send?.value, property: send?.property }).toEqual({
				path,
				value: undefined,
				property: undefined,
			});
			expect(send?.preSend).toHaveLength(1);
		}
	});

	for (const { path, displayName, property, sample } of JSON_BODY_FIELDS) {
		it(`puts ${path} on the body as "${property}"`, async () => {
			const options = await preSendOf(path).call(
				parameterContext({ [path]: JSON.stringify(sample) }) as never,
				{ body: { mode: 'manual' } } as never,
			);

			expect(options.body).toEqual({ mode: 'manual', [property]: sample });
		});

		// Every one of these fields takes a container, and each takes exactly one
		// of the two. `"42"` parses and used to travel as `{"settings": 42}`.
		it(`refuses a JSON scalar on ${path}`, async () => {
			for (const scalar of ['42', '"text"', 'true', 'null']) {
				await expect(
					preSendOf(path).call(
						parameterContext({ [path]: scalar }) as never,
						{
							body: {},
						} as never,
					),
					`${path} accepted ${scalar}`,
				).rejects.toThrow(displayName);
			}
		});

		it(`refuses the container ${path} does not take`, async () => {
			const wrong = Array.isArray(sample) ? '{"op":"delete"}' : '[{"op":"delete"}]';

			await expect(
				preSendOf(path).call(
					parameterContext({ [path]: wrong }) as never,
					{
						body: {},
					} as never,
				),
			).rejects.toThrow(displayName);
		});

		it(`fails the item when ${path} is not valid JSON`, async () => {
			await expect(
				preSendOf(path).call(
					parameterContext({ [path]: '{not json' }) as never,
					{
						body: { 'metadata.title': 'Applied anyway' },
					} as never,
				),
			).rejects.toThrow(displayName);
		});

		it(`leaves ${path} off the body when it is empty`, async () => {
			const options = await preSendOf(path).call(
				parameterContext({ [path]: '   ' }) as never,
				{ body: { mode: 'manual' } } as never,
			);

			expect(options.body).toEqual({ mode: 'manual' });
		});

		// The three cases below are the ones a resolved value cannot tell apart
		// from an untouched field, and the ones the first version of this guard
		// let through: the field was set, its expression produced nothing, and
		// the request went out without it behind a green node. Reaching this
		// preSend at all means the author added the field — n8n walks a
		// collection's options only for the keys present in its value
		// (`n8n-core` routing-node, `Object.keys(value).includes(...)`).
		for (const [label, resolved, expression] of [
			['null', null, '={{ null }}'],
			['undefined', undefined, '={{ $json.doesNotExist }}'],
			['an empty string', '', "={{ $json.settings || '' }}"],
		] as const) {
			it(`fails the item when ${path} holds an expression resolving to ${label}`, async () => {
				await expect(
					preSendOf(path).call(
						parameterContext({ [path]: resolved }, { [path]: expression }) as never,
						{ body: { mode: 'manual', metadata: { description: 'Applied anyway' } } } as never,
					),
				).rejects.toThrow(displayName);
			});
		}

		// n8n cannot actually route this preSend for a field that is not in the
		// collection, so this pins the defensive branch rather than a reachable
		// path — and guards the day that guarantee changes.
		it(`leaves ${path} off the body when the field is not set at all`, async () => {
			const options = await preSendOf(path).call(
				parameterContext({}) as never,
				{
					body: { mode: 'manual' },
				} as never,
			);

			expect(options.body).toEqual({ mode: 'manual' });
		});
	}
});

describe('response routing', () => {
	it('addresses the response endpoints of a survey', () => {
		expect(resolveRequest(properties, 'response', 'getAll', { surveyId: SURVEY_ID })).toEqual({
			method: 'GET',
			url: `/surveys/${SURVEY_ID}/responses`,
		});
		expect(
			resolveRequest(properties, 'response', 'getAggregates', { surveyId: SURVEY_ID }),
		).toEqual({ method: 'GET', url: `/surveys/${SURVEY_ID}/responses/aggregates` });
		expect(resolveRequest(properties, 'response', 'getCrosstab', { surveyId: SURVEY_ID })).toEqual({
			method: 'GET',
			url: `/surveys/${SURVEY_ID}/responses/crosstab`,
		});
		expect(resolveRequest(properties, 'survey', 'getStats', { surveyId: SURVEY_ID })).toEqual({
			method: 'GET',
			url: `/surveys/${SURVEY_ID}/responses/stats`,
		});
	});

	// Two operations, two endpoints. They were one operation switching on an
	// `exportType` parameter, which is why the parameter the editor shows had to
	// be `responseFormat` on one branch and `chartFormat` on the other — two
	// parameters cannot share a name under one operation. Both always sent
	// `format` on the wire; what the split buys is that the parameter is now
	// called what the contract calls it.
	it('routes each export to its own endpoint', () => {
		expect(
			resolveRequest(properties, 'response', 'exportResponses', { surveyId: SURVEY_ID }),
		).toEqual({ method: 'POST', url: `/surveys/${SURVEY_ID}/responses/export/responses` });
		expect(resolveRequest(properties, 'response', 'exportCharts', { surveyId: SURVEY_ID })).toEqual(
			{ method: 'POST', url: `/surveys/${SURVEY_ID}/responses/export/charts` },
		);
	});

	// `pptx` and `chart_json` are produced by the export request itself: the API
	// documents `wait` as ignored for them, and the answer carries the result
	// instead of a `job_id`. An always-visible toggle therefore offered a choice
	// that did nothing and implied a job to poll, and Get Chart Export Status
	// wired to that absent ID answered "Method not allowed".

	// The `?? []` is load-bearing, here and on the idempotency assertion above.
	// `expect(undefined).toContain(x)` *passes* in Vitest 3.2.7 — measured — so an
	// operation that declares no `send` block at all satisfied this as written,
	// which is precisely the operation whose guard has gone missing.
	// `expect([]).toContain(x)` fails the way the sentence reads.
	it('guards the incompatible list order', () => {
		expect(findOperation(properties, 'response', 'getAll').routing?.send?.preSend ?? []).toContain(
			rejectAscendingWithIncomplete,
		);
	});

	it('unwraps the crosstab payload to its own root', () => {
		expect(
			findOperation(properties, 'response', 'getCrosstab').routing?.output?.postReceive,
		).toEqual([{ type: 'rootProperty', properties: { property: 'data.crosstab' } }]);
	});

	/**
	 * `Get Aggregates` is the one payload whose sibling is not derivable.
	 * `unresolved_question_ids` is what tells "this question has no answers"
	 * apart from "you asked for a question the published survey does not have",
	 * and the API's contract says in as many words: *"Check this before reading
	 * a missing question as 'no answers'."* A `rootProperty: 'data.aggregates'`
	 * dropped exactly that key.
	 */
	it('keeps the aggregates envelope intact instead of narrowing past it', async () => {
		const postReceive = findOperation(properties, 'response', 'getAggregates').routing?.output
			?.postReceive;

		expect(postReceive?.[0]).toEqual({
			type: 'rootProperty',
			properties: { property: 'data' },
		});

		const flatten = postReceive?.[1] as PostReceiveAction;
		const items = await flatten.call(
			parameterContext({}) as never,
			[
				{
					json: {
						aggregates: { totalFiltered: 3, questions: [] },
						unresolved_question_ids: ['q_nope'],
					},
				},
			] as never,
			{} as never,
		);

		// The two keys the item has always carried stay where a shipped workflow
		// reads them, and the field the contract tells callers to check arrives
		// next to them rather than being thrown away.
		expect(items[0].json).toEqual({
			totalFiltered: 3,
			questions: [],
			unresolved_question_ids: ['q_nope'],
		});
	});

	it('leaves an aggregates payload without the sibling exactly as it was', async () => {
		const flatten = findOperation(properties, 'response', 'getAggregates').routing?.output
			?.postReceive?.[1] as PostReceiveAction;

		const items = await flatten.call(
			parameterContext({}) as never,
			[{ json: { aggregates: { totalFiltered: 1, questions: [{ questionId: 'q1' }] } } }] as never,
			{} as never,
		);

		expect(items[0].json).toEqual({ totalFiltered: 1, questions: [{ questionId: 'q1' }] });
	});

	it('maps the crosstab questions onto the documented query parameters', () => {
		expect(sendMapping({ resource: 'response', operation: 'getCrosstab' })).toEqual([
			{ name: 'questionX', type: 'query', property: 'question_x' },
			{ name: 'questionY', type: 'query', property: 'question_y' },
		]);
	});

	it('offers each export only the formats it supports, both under `format`', () => {
		const forCharts = visibleFields(properties, {
			resource: 'response',
			operation: 'exportCharts',
		}).find((field) => field.name === 'format');
		const forResponses = visibleFields(properties, {
			resource: 'response',
			operation: 'exportResponses',
		}).find((field) => field.name === 'format');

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

/**
 * `date_from`, `date_to` and `include_incomplete_participations` narrow the
 * ranked view a `row_no` is resolved against, and the API forwards them on
 * `mode: "rows"` alone.
 *
 * The node used to offer all three under **All Responses** — the one mode that
 * now answers `400 "<field> cannot be combined with mode='all' …"` to every one
 * of them, *including* **Include Incomplete Participations** left switched off,
 * because n8n sends a collection entry the author added even at its own default
 * — and to offer none of them under **Selected Rows**, the mode whose ranks are
 * meaningless without them. Measured before the move: a Get Many carrying
 * `Date To` listed `resp_vwbniUynf31lFXJd-oQKKw` as row 1, the delete node
 * fed that `row_no` answered `200 deleted_count: 1`, and the participation it
 * removed was `resp_L4KD_WkMgK44GcdBJ6cAOA` — the newest response in the
 * survey, which the filter had excluded from the list.
 *
 * So both halves are pinned: they reach the wire on `rows`, and no field of an
 * `all` delete can put one there.
 */
describe('response:delete narrowing filters', () => {
	/** The `routing.send` mappings a collection's own options declare. */
	function collectionSendMapping(parameters: Record<string, unknown>, collection: string) {
		const field = visibleFields(properties, parameters).find(
			(candidate) => candidate.name === collection,
		);

		return ((field?.options ?? []) as INodeProperties[])
			.filter((option) => option.routing?.send?.property !== undefined)
			.map((option) => ({
				name: option.name,
				type: option.routing?.send?.type,
				property: option.routing?.send?.property,
			}));
	}

	it('offers the three filters on Selected Rows, routed to the delete body', () => {
		expect(
			collectionSendMapping(
				{ resource: 'response', operation: 'delete', deleteMode: 'rows' },
				'deleteOptions',
			),
		).toEqual([
			{ name: 'dateFrom', type: 'body', property: 'date_from' },
			{ name: 'dateTo', type: 'body', property: 'date_to' },
			{
				name: 'includeIncompleteParticipations',
				type: 'body',
				property: 'include_incomplete_participations',
			},
		]);
	});

	/**
	 * A sentinel over every field the mode displays, collection options
	 * included, rather than over `deleteOptions` by name — the point is that an
	 * `all` delete cannot put any of these five on the body, whichever field a
	 * later change might route them from. `row_numbers` and `response_ids` are
	 * in the list because the same API guard refuses them for the same reason;
	 * the node builds those two in a preSend that returns early outside its own
	 * mode, which `response-delete.test.ts` covers.
	 */
	it.each(['all', 'ids'])('routes no narrowing filter on a %s delete', (deleteMode) => {
		const parameters = { resource: 'response', operation: 'delete', deleteMode };
		const routed = visibleFields(properties, parameters).flatMap((field) => [
			field.routing?.send?.property,
			...((field.options ?? []) as INodeProperties[]).map(
				(option) => option.routing?.send?.property,
			),
		]);

		expect(routed).not.toContain('date_from');
		expect(routed).not.toContain('date_to');
		expect(routed).not.toContain('include_incomplete_participations');
		expect(routed).not.toContain('row_numbers');
		expect(routed).not.toContain('response_ids');
	});

	/**
	 * The failure this whole change is about is silent, and a collection is
	 * silent too: it shows nothing until "Add filter" is pressed, so an author
	 * who never presses it never reads a word about the filters. The warning
	 * therefore has to live outside the collection, which is what this pins.
	 */
	it('warns about the rank-to-filter match without the collection being opened', () => {
		const visible = (deleteMode: string) =>
			visibleFields(properties, { resource: 'response', operation: 'delete', deleteMode });
		const notice = visible('rows').find((field) => field.type === 'notice');

		expect(notice?.name).toBe('rowNumbersFilterNotice');
		expect(notice?.displayName).toMatch(/filtered set/i);
		// The alternative selector, named where the hazard is described: it is
		// the only one immune to the mismatch, and the row that carries the
		// `row_no` carries the `response_id` too.
		expect(notice?.displayName).toMatch(/response_id/);
		expect(visible('all').filter((field) => field.type === 'notice')).toEqual([]);
		expect(visible('ids').filter((field) => field.type === 'notice')).toEqual([]);
	});

	it('keeps the delete-all confirmation on All Responses alone', () => {
		const shows = (deleteMode: string) =>
			visibleFields(properties, {
				resource: 'response',
				operation: 'delete',
				deleteMode,
			}).some((field) => field.name === 'confirmDeleteAll');

		expect(shows('all')).toBe(true);
		expect(shows('rows')).toBe(false);
		expect(shows('ids')).toBe(false);
	});
});

// What the key itself has to be — stable across the attempts of one write,
// different across different writes — lives in `idempotency.test.ts`. Only the
// routing question belongs here: which operations carry the header at all.

describe('parseJsonIntoBody', () => {
	it('parses the parameter onto the request body', async () => {
		const context = {
			getNodeParameter: () => '[{"type":"text","question":"Your name?"}]',
			getNode: () => ({}),
		};

		const options = await parseJsonIntoBody('questions', 'questions', 'Questions', 'array').call(
			context as never,
			{
				body: { mode: 'manual' },
			} as never,
		);

		expect(options.body).toEqual({
			mode: 'manual',
			questions: [{ type: 'text', question: 'Your name?' }],
		});
	});

	it('leaves the body alone when the parameter is empty', async () => {
		const context = { getNodeParameter: () => '   ', getNode: () => ({}) };

		const options = await parseJsonIntoBody('questions', 'questions', 'Questions', 'array').call(
			context as never,
			{
				body: { mode: 'ai' },
			} as never,
		);

		expect(options.body).toEqual({ mode: 'ai' });
	});

	it('names the offending parameter when the JSON is broken', async () => {
		const context = { getNodeParameter: () => '{not json', getNode: () => ({}) };

		await expect(
			parseJsonIntoBody('questions', 'questions', 'Questions', 'array').call(
				context as never,
				{ body: {} } as never,
			),
		).rejects.toThrow(/Questions/i);
	});

	it('takes a value an expression already parsed for it', async () => {
		// A whole-value expression hands over the resolved object, not its text.
		const context = parameterContext(
			{ settings: { show_progress: false } },
			{ settings: '={{ { show_progress: false } }}' },
		);

		const options = await parseJsonIntoBody('settings', 'settings', 'Settings', 'object').call(
			context as never,
			{ body: { mode: 'manual' } } as never,
		);

		expect(options.body).toEqual({ mode: 'manual', settings: { show_progress: false } });
	});

	it('names the field, not the expression, when the expression produced nothing', async () => {
		const context = parameterContext({ settings: null }, { settings: '={{ null }}' });

		await expect(
			parseJsonIntoBody('settings', 'settings', 'Settings', 'object').call(
				context as never,
				{
					body: {},
				} as never,
			),
		).rejects.toThrow(/"Settings" field is set, but produced no value/);
	});

	/**
	 * `"42"` is valid JSON and used to travel as `{"settings": 42}` on all seven
	 * structured fields. The API refuses it, so the only cost is a round trip —
	 * but the field is the node's own, it knows which of the two container
	 * shapes it takes, and saying so beats forwarding a value that cannot mean
	 * anything.
	 */
	it.each(['42', '"text"', 'true', 'null'])(
		'refuses the JSON scalar %s where an object is meant',
		async (raw) => {
			const context = { getNodeParameter: () => raw, getNode: () => ({}) };

			await expect(
				parseJsonIntoBody('settings', 'settings', 'Settings', 'object').call(
					context as never,
					{
						body: {},
					} as never,
				),
			).rejects.toThrow(/"Settings"/);
		},
	);

	it.each(['42', '"text"', 'true', '{"op":"add"}'])(
		'refuses %s where an array of operations is meant',
		async (raw) => {
			const context = { getNodeParameter: () => raw, getNode: () => ({}) };

			await expect(
				parseJsonIntoBody(
					'updateFields.logicRuleOperations',
					'logic_rule_operations',
					'Logic Rule Operations',
					'array',
				).call(context as never, { body: {} } as never),
			).rejects.toThrow(/"Logic Rule Operations"/);
		},
	);

	it('still accepts the container shape each field declares', async () => {
		const asObject = await parseJsonIntoBody('settings', 'settings', 'Settings', 'object').call(
			{ getNodeParameter: () => '{"show_progress":true}', getNode: () => ({}) } as never,
			{ body: {} } as never,
		);
		const asArray = await parseJsonIntoBody(
			'updateFields.logicRuleOperations',
			'logic_rule_operations',
			'Logic Rule Operations',
			'array',
		).call(
			{ getNodeParameter: () => '[{"op":"delete","rule_id":"r1"}]', getNode: () => ({}) } as never,
			{ body: {} } as never,
		);

		expect(asObject.body).toEqual({ settings: { show_progress: true } });
		expect(asArray.body).toEqual({ logic_rule_operations: [{ op: 'delete', rule_id: 'r1' }] });
	});

	/**
	 * `PATCH /surveys/{survey_id}` refuses an update that requests nothing —
	 * measured as `400 No change was requested: question_operations carried no
	 * fields` for every one of the seven sections. n8n was the only shipped
	 * caller that could send one: `[]` and `{}` are the right container shape,
	 * so they used to travel.
	 *
	 * Refused rather than dropped. Dropping the field silently is what this
	 * whole preSend exists to prevent, and dropping the only section would leave
	 * `{"mode":"manual"}` on the wire, which the API answers with a vaguer
	 * message that no longer names the field the author typed into.
	 */
	it.each([
		{ label: 'a typed-in empty list', raw: '[]' },
		{ label: 'an expression that produced an empty list', raw: [] as unknown },
		{ label: 'an empty list with whitespace around it', raw: '  [ ]  ' },
	])('refuses $label on an operations field', async ({ raw }) => {
		const context = { getNodeParameter: () => raw, getNode: () => ({}) };

		await expect(
			parseJsonIntoBody(
				'updateFields.questionOperations',
				'question_operations',
				'Question Operations',
				'array',
			).call(context as never, { body: { mode: 'manual' } } as never),
		).rejects.toThrow(/"Question Operations" field is an empty list/);
	});

	it.each([
		{ label: 'a typed-in empty object', raw: '{}' },
		{ label: 'an expression that produced an empty object', raw: {} as unknown },
	])('refuses $label on a section field', async ({ raw }) => {
		const context = { getNodeParameter: () => raw, getNode: () => ({}) };

		await expect(
			parseJsonIntoBody('updateFields.settings', 'settings', 'Settings', 'object').call(
				context as never,
				{ body: { mode: 'manual' } } as never,
			),
		).rejects.toThrow(/"Settings" field is an empty object/);
	});

	/**
	 * The distinction the refusal above is built on, and the reason it is not
	 * simply "omit anything empty": a form control the author never filled in
	 * means *"I am not touching this section"* and is omitted in silence, while
	 * an expression that resolved to `[]` means *"I asked for entries and there
	 * were none"* and is a caller bug worth surfacing. `isLeftBlank` is what
	 * tells the two apart — `getNodeParameter` alone cannot, because it hands
	 * back the resolved value either way.
	 */
	it('still omits a field the author left blank, without refusing it', async () => {
		const blank = parameterContext(
			{ 'updateFields.questionOperations': '' },
			{ 'updateFields.questionOperations': '' },
		);

		const options = await parseJsonIntoBody(
			'updateFields.questionOperations',
			'question_operations',
			'Question Operations',
			'array',
		).call(blank as never, { body: { mode: 'manual' } } as never);

		expect(options.body).toEqual({ mode: 'manual' });
	});

	/**
	 * The node never puts an empty section on the wire, whichever field it is.
	 * Pinned across every structured field rather than the two probed above, so
	 * a field added later inherits the rule instead of quietly reopening the
	 * hole.
	 */
	it('sends no empty container from any structured field of the node', async () => {
		const jsonFields = properties
			.flatMap((property) =>
				property.type === 'collection'
					? ((property.options ?? []) as INodeProperties[])
					: [property],
			)
			.filter((field) => field.type === 'json' && field.routing?.send?.preSend !== undefined);

		expect(jsonFields.length).toBeGreaterThan(0);

		for (const field of jsonFields) {
			for (const empty of ['[]', '{}']) {
				const context = { getNodeParameter: () => empty, getNode: () => ({}) };
				const preSend = (field.routing?.send?.preSend ?? []) as PreSendAction[];

				for (const hook of preSend) {
					await expect(
						hook.call(context as never, { body: { mode: 'manual' } } as never),
						`${field.name} accepted the empty container ${empty}`,
					).rejects.toThrow();
				}
			}
		}
	});

	it('declares the container shape on every structured field of the node', async () => {
		// Every `type: 'json'` field the node exposes routes through
		// `parseJsonIntoBody`, and each of them takes either an object or an
		// array — never a bare scalar. A new one added without a shape is what
		// this catches.
		const jsonFields = properties
			.flatMap((property) =>
				property.type === 'collection'
					? ((property.options ?? []) as INodeProperties[])
					: [property],
			)
			.filter((field) => field.type === 'json' && field.routing?.send?.preSend !== undefined);

		expect(jsonFields.length).toBeGreaterThan(0);

		for (const field of jsonFields) {
			const context = { getNodeParameter: () => '42', getNode: () => ({}) };
			const preSend = (field.routing?.send?.preSend ?? []) as PreSendAction[];

			for (const hook of preSend) {
				await expect(
					hook.call(context as never, { body: {} } as never),
					`${field.name} accepted the scalar 42`,
				).rejects.toThrow();
			}
		}
	});
});

describe('rejectAscendingWithIncomplete', () => {
	const run = async (parameters: Record<string, unknown>) =>
		await rejectAscendingWithIncomplete.call(
			parameterContext(parameters) as never,
			{
				qs: {},
			} as never,
		);

	it('refuses the pair the API answers 400 for', async () => {
		await expect(
			run({ 'options.order': 'asc', 'options.includeIncompleteParticipations': true }),
		).rejects.toThrow(/Ascending/);
	});

	it('allows either option on its own, and the defaults', async () => {
		await expect(run({ 'options.order': 'asc' })).resolves.toEqual({ qs: {} });
		await expect(run({ 'options.includeIncompleteParticipations': true })).resolves.toEqual({
			qs: {},
		});
		await expect(
			run({ 'options.order': 'desc', 'options.includeIncompleteParticipations': true }),
		).resolves.toEqual({ qs: {} });
		await expect(run({})).resolves.toEqual({ qs: {} });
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
				allow_other: true,
				randomize_options: true,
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
				{
					type: 'scale',
					question: 'Confidence?',
					max: 10,
					scaleLabelMin: 'Low',
					scaleLabelMax: 'High',
				},
			]),
		);
		expect((scale.body as Record<string, unknown>).questions).toEqual([
			{
				type: 'scale',
				question: 'Confidence?',
				max: 10,
				// `scaleLabels.min` is the label text and stays; the numeric `min`
				// is the one the server refuses to accept.
				scale_labels: { min: 'Low', max: 'High' },
			},
		]);
	});

	it('puts text-rating labels into matrix_columns, not options', async () => {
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
			{ type: 'text-rating', question: 'Rate the support', matrix_columns: ['Poor', 'Great'] },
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

	it('takes a question array an expression already parsed', async () => {
		const options = await call(
			builderContext([], {
				questionInput: 'json',
				questions: [{ type: 'text', question: 'From an expression' }],
			}),
		);

		expect((options.body as Record<string, unknown>).questions).toEqual([
			{ type: 'text', question: 'From an expression' },
		]);
	});

	// `POST /surveys` accepts a create with no `questions` key and answers 200,
	// so each of these used to produce a real, empty survey behind a green node
	// while the builder branch refused the very same thing.
	for (const [label, value] of [
		['blank', '   '],
		['an expression resolving to null', null],
		['an expression resolving to undefined', undefined],
		['an empty array', '[]'],
		['an array an expression resolved to nothing in', []],
	] as const) {
		it(`refuses a JSON question list that is ${label}`, async () => {
			await expect(
				call(builderContext([], { questionInput: 'json', questions: value })),
			).rejects.toThrow(/at least one question/);
		});
	}

	it('refuses a JSON question value that is not a list', async () => {
		await expect(
			call(
				builderContext([], {
					questionInput: 'json',
					questions: '{"type":"text","question":"Alone"}',
				}),
			),
		).rejects.toThrow(/array of question objects/);
	});

	it('refuses malformed JSON rather than sending the create without questions', async () => {
		await expect(
			call(builderContext([], { questionInput: 'json', questions: '[{"type":' })),
		).rejects.toThrow(/valid JSON/);
	});
});

describe('setAiTitleIntoBody', () => {
	function aiTitleField(): INodeProperties {
		const field = visibleFields(properties, {
			resource: 'survey',
			operation: 'create',
			mode: 'ai',
		}).find((candidate) => candidate.name === 'title');

		if (field === undefined) {
			throw new Error('No Title field is visible for survey:create in AI mode');
		}

		return field;
	}

	it('routes the AI-mode title through a preSend, not a dotted body property', () => {
		// n8n assembles the body with lodash `set`, which materialises the parent
		// before it assigns — so `property: 'metadata.title'` shipped
		// `metadata: {}` on every AI create that left the title empty.
		const send = aiTitleField().routing?.send;

		expect(send?.property).toBeUndefined();
		expect(send?.value).toBeUndefined();
		expect(send?.preSend).toEqual([setAiTitleIntoBody]);
	});

	it('leaves metadata off the request entirely when no title was given', async () => {
		const options = await setAiTitleIntoBody.call(
			parameterContext({ title: '   ' }) as never,
			{
				body: { mode: 'ai', ai_prompt: 'Kundenzufriedenheit' },
			} as never,
		);

		expect(options.body).toEqual({ mode: 'ai', ai_prompt: 'Kundenzufriedenheit' });
		expect(options.body).not.toHaveProperty('metadata');
	});

	it('puts a given title on metadata.title', async () => {
		const options = await setAiTitleIntoBody.call(
			parameterContext({ title: '  AI Titel  ' }) as never,
			{ body: { mode: 'ai', ai_prompt: 'Kundenzufriedenheit' } } as never,
		);

		expect(options.body).toEqual({
			mode: 'ai',
			ai_prompt: 'Kundenzufriedenheit',
			metadata: { title: 'AI Titel' },
		});
	});

	it('joins a metadata object another field already put on the body', async () => {
		const options = await setAiTitleIntoBody.call(
			parameterContext({ title: 'AI Titel' }) as never,
			{ body: { mode: 'ai', metadata: { description: 'nur Beschreibung' } } } as never,
		);

		expect(options.body).toEqual({
			mode: 'ai',
			metadata: { description: 'nur Beschreibung', title: 'AI Titel' },
		});
	});
});

/**
 * The sections whose keys are a fixed list — `settings`, `welcome_page`,
 * `end_page` — were JSON fields until they became collections, and
 * `setSectionIntoBody` is what puts a collection back where the API expects it.
 *
 * What it has to get right is the three-state distinction the whole design
 * rests on. A collection reports only the fields an author added, so a setting
 * left out keeps its stored value while `false` turns it off; and a section
 * with nothing in it must not be sent at all, because an empty `settings: {}`
 * is a change that asks for nothing and the API refuses it naming a key the
 * author never typed.
 */
describe('section collections', () => {
	const SECTIONS = [
		{
			path: 'updateFields.settings',
			property: 'settings',
			added: { showProgress: false, masterLocale: 'de-DE' },
			expected: { show_progress: false, master_locale: 'de-DE' },
		},
		{
			path: 'updateFields.endPage',
			property: 'end_page',
			added: { showButton: true, buttonText: 'Zur Website' },
			expected: { show_button: true, button_text: 'Zur Website' },
		},
		{
			path: 'additionalFields.welcomePage',
			property: 'welcome_page',
			added: { enabled: true, title: '  Willkommen  ' },
			expected: { enabled: true, title: 'Willkommen' },
		},
	];

	const preSendFor = (path: string) => {
		const [collection, option] = path.split('.');
		const parent = properties.find((candidate) => candidate.name === collection);
		const field = ((parent?.options ?? []) as INodeProperties[]).find(
			(candidate) => candidate.name === option,
		);
		const preSend = field?.routing?.send?.preSend ?? [];
		expect(preSend).toHaveLength(1);
		return preSend[0] as (
			this: unknown,
			options: { body?: Record<string, unknown> },
		) => Promise<{ body: Record<string, unknown> }>;
	};

	const run = async (path: string, collected: Record<string, unknown>) =>
		preSendFor(path).call({ getNodeParameter: () => collected } as never, {
			body: { mode: 'manual' },
		});

	for (const { path, property, added, expected } of SECTIONS) {
		it(`puts ${path} on the body as "${property}", in the API's spelling`, async () => {
			const options = await run(path, added);

			expect(options.body).toEqual({ mode: 'manual', [property]: expected });
		});

		it(`leaves ${property} off the body when nothing was added`, async () => {
			const options = await run(path, {});

			expect(options.body).toEqual({ mode: 'manual' });
		});

		it(`leaves ${property} off the body when every added field is blank`, async () => {
			const blank = Object.fromEntries(Object.keys(added).map((key) => [key, '   ']));
			const options = await run(path, blank);

			expect(options.body).toEqual({ mode: 'manual' });
		});
	}

	it('keeps `false`, which is an answer, where it drops a blank string', async () => {
		// The distinction that cannot be got wrong: a patch saying `false` turns a
		// setting off, and a field the author never added must not become one.
		const options = await run('updateFields.settings', {
			hideBranding: false,
			showProgress: '',
		});

		expect(options.body).toEqual({ mode: 'manual', settings: { hide_branding: false } });
	});

	it('keeps an empty language list, which is also an answer', async () => {
		const options = await run('updateFields.settings', { additionalLocales: [] });

		expect(options.body).toEqual({ mode: 'manual', settings: { additional_locales: [] } });
	});
});
