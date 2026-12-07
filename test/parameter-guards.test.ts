import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';

import {
	buildQuestionsIntoBody,
	rejectIncompatibleListOptions,
	requireTitleInManualMode,
	setDeleteRowNumbers,
} from '../nodes/EmpirioAi/GenericFunctions';
import { getOffsetPaginator } from '../nodes/EmpirioAi/Pagination';
import { EmpirioAiTrigger } from '../nodes/EmpirioAiTrigger/EmpirioAiTrigger.node';
import { empirioApiRequest } from '../nodes/shared/transport';

/**
 * Every guard in the node reads its decision out of a node parameter, and every
 * one of those reads used to be a cast — `as string`, `as boolean`. A cast is an
 * assertion, not a check, and three routes put a value of another type behind
 * it:
 *
 * - an expression on the field, which n8n evaluates whatever the field's type;
 * - `noDataExpression`, which makes n8n hand the parameter back **unevaluated**,
 *   so a stored `={{ false }}` arrives as the truthy string `{{ false }}`;
 * - an AI tool call, which can put anything into a parameter the model fills in.
 *
 * `Delete Mode` is the case that made this a class rather than a curiosity,
 * and it is pinned in `response-delete.test.ts`. This file covers every other
 * guard in the package with the same hostile values, so the next one
 * written as a cast fails here rather than on someone's data.
 */

/** A context whose parameters answer exactly what the test asks for. */
function context(parameters: Record<string, unknown>) {
	return {
		getNodeParameter: (name: string, fallback?: unknown) =>
			name in parameters ? parameters[name] : fallback,
		getNode: () => ({ name: 'empirio.ai', type: 'empirioAi' }),
	};
}

/** Values that pass a truthiness check but are not the toggle they stand in for. */
const NOT_A_TOGGLE = ['={{ false }}', '{{ false }}', 'false', 'no', '0', 'true', 1, [], {}, null];

/** Values that pass an `as string` cast but are not a value the dropdown offers. */
const NOT_A_CHOICE = ['={{ "asc" }}', '{{ "asc" }}', 'ASC', 'ascending', '', 0, true, [], {}, null];

describe('response:getAll — the ascending/incomplete pair', () => {
	const run = async (parameters: Record<string, unknown>) =>
		await rejectIncompatibleListOptions.call(context(parameters) as never, { qs: {} } as never);

	it('still refuses the pair, and still allows either alone', async () => {
		await expect(
			run({ 'options.order': 'asc', 'options.includeIncompleteParticipations': true }),
		).rejects.toThrow(/Ascending/);
		await expect(run({ 'options.order': 'asc' })).resolves.toEqual({ qs: {} });
		await expect(run({ 'options.includeIncompleteParticipations': true })).resolves.toEqual({
			qs: {},
		});
	});

	/**
	 * The guard and the wire read the same parameter: whatever it holds also goes
	 * out as `include_incomplete_participations`. A truthy non-boolean therefore
	 * walked past `includeIncomplete !== true` *and* arrived at the API as true,
	 * which is the combination that silently drops the oldest rows.
	 */
	it.each(NOT_A_TOGGLE)(
		'refuses %j on Include Incomplete Participations instead of reading it as off',
		async (value) => {
			await expect(
				run({ 'options.order': 'asc', 'options.includeIncompleteParticipations': value }),
			).rejects.toThrow(/Include Incomplete Participations/);
		},
	);

	it.each(NOT_A_CHOICE)(
		'refuses %j on Order instead of reading it as descending',
		async (value) => {
			await expect(
				run({ 'options.order': value, 'options.includeIncompleteParticipations': true }),
			).rejects.toThrow(/"Order"/);
		},
	);
});

describe('Return All', () => {
	/** Two pages of one row, the second reporting itself as the last. */
	const paginate = async (returnAll: unknown) => {
		let calls = 0;
		const paginationContext = {
			...context({ returnAll }),
			makeRoutingRequest: async () => {
				calls += 1;
				return [
					{ json: { ok: true, data: { responses: [{ row_number: calls }], has_more: calls < 2 } } },
				];
			},
		};

		const items = await getOffsetPaginator({ itemsProperty: 'responses', pageSize: 1 }).call(
			paginationContext as never,
			{ options: { qs: {} } } as never,
		);

		return { items, calls };
	};

	it('fetches one page when off and follows has_more when on', async () => {
		expect((await paginate(false)).calls).toBe(1);
		expect((await paginate(true)).calls).toBe(2);
	});

	it.each(NOT_A_TOGGLE)(
		'refuses %j rather than reading it as "fetch everything"',
		async (value) => {
			await expect(paginate(value)).rejects.toThrow(/Return All/);
		},
	);
});

describe('survey:create — Mode', () => {
	const run = async ({ title, ...parameters }: Record<string, unknown>) =>
		await requireTitleInManualMode.call(
			context({ ...parameters, 'additionalFields.settings.general.title': title }) as never,
			{ url: '' } as never,
		);

	it('still requires a title in manual mode and still skips the check in AI mode', async () => {
		await expect(run({ mode: 'manual', title: '' })).rejects.toThrow(/needs a title/);
		await expect(run({ mode: 'manual', title: 'Q3 survey' })).resolves.toBeDefined();
		await expect(run({ mode: 'ai', title: '' })).resolves.toBeDefined();
	});

	/**
	 * `!== 'manual'` read every unexpected value as AI mode and skipped the
	 * check — while the same value went out as the request's `mode`, so the API
	 * answered a validation error the node had a better message for.
	 */
	it.each(['={{ "manual" }}', '{{ "manual" }}', 'Manual', 'MANUAL', '', 0, true, [], {}, null])(
		'refuses %j rather than treating it as AI mode',
		async (value) => {
			await expect(run({ mode: value, title: '' })).rejects.toThrow(/"Mode"/);
		},
	);
});

describe('survey:create — Questions input', () => {
	const run = async (parameters: Record<string, unknown>) =>
		await buildQuestionsIntoBody.call(context(parameters) as never, { url: '' } as never);

	it('still reads the JSON field for json and the builder for builder', async () => {
		await expect(
			run({ questionInput: 'json', questions: '[{"type":"text","title":"Why?"}]' }),
		).resolves.toMatchObject({ body: { questions: [{ type: 'text', title: 'Why?' }] } });
		await expect(run({ questionInput: 'builder', questionsBuilder: {} })).rejects.toThrow(
			/at least one question/,
		);
	});

	it.each(['={{ "json" }}', '{{ "json" }}', 'JSON', 'Builder', '', 0, true, [], {}, null])(
		'refuses %j rather than falling back to the builder',
		async (value) => {
			await expect(
				run({ questionInput: value, questions: '[{"type":"text","title":"Why?"}]' }),
			).rejects.toThrow(/"Questions"/);
		},
	);
});

describe('describeValue is what every refusal uses', () => {
	const run = async (selection: unknown) =>
		await setDeleteRowNumbers.call(context({ selection, rowNumbers: '3' }) as never, {
			url: '',
		} as never);

	/**
	 * `readDeleteMode` printed `String(raw)`, which produced the
	 * self-contradictory *'"Delete Mode" has to be "Selected Rows" or "All
	 * Responses", not all'* for `["all"]` — `all` **is** one of the values it
	 * offers — and *"not [object Object]"* for an object.
	 */
	it('describes a list as a list rather than printing its contents', async () => {
		await expect(run(['all'])).rejects.toThrow(/not a list/);
		await expect(run(['all'])).rejects.not.toThrow(/not all$/);
	});

	it('describes an object as an object rather than as [object Object]', async () => {
		await expect(run({ m: 'all' })).rejects.toThrow(/not an object/);
	});

	it('still quotes a string and still names null', async () => {
		await expect(run('everything')).rejects.toThrow(/not "everything"/);
		await expect(run(null)).rejects.toThrow(/not null/);
	});
});

describe('Authentication', () => {
	const call = async (authentication: unknown) =>
		await empirioApiRequest.call(
			{
				...context({ authentication }),
				getCredentials: async () => ({ baseUrl: 'https://example.invalid/rest/v1' }),
				helpers: { httpRequestWithAuthentication: async () => ({ ok: true, data: {} }) },
			} as never,
			'GET',
			'/me',
		);

	it.each(['apiKey', 'oAuth2'])('identifies programmatic requests with %s authentication', async (authentication) => {
		let headers: unknown;
		await empirioApiRequest.call({
			...context({ authentication }),
			getCredentials: async () => ({ baseUrl: 'https://example.invalid/rest/v1' }),
			helpers: { httpRequestWithAuthentication: async (_type: string, options: { headers: unknown }) => {
				headers = options.headers;
				return { ok: true, data: {} };
			} },
		} as never, 'GET', '/me');
		expect(headers).toMatchObject({ 'X-Empirio-Client': 'n8n' });
	});

	it('accepts both methods the selector offers', async () => {
		await expect(call('apiKey')).resolves.toEqual({});
		await expect(call('oAuth2')).resolves.toEqual({});
	});

	/**
	 * `credentialTypeFor` answers everything that is not exactly `oAuth2` with
	 * the API-key type, so a near miss silently fetched the wrong credential and
	 * surfaced as "credential not set" on a credential that was.
	 */
	it.each(['oauth2', 'OAuth2', '={{ "oAuth2" }}', 'apikey', '', 0, true, [], {}, null])(
		'refuses %j rather than quietly using the API key credential',
		async (value) => {
			await expect(call(value)).rejects.toThrow(/"Authentication"/);
		},
	);
});

describe('trigger — Output', () => {
	const trigger = new EmpirioAiTrigger();
	const SECRET = 'whsec_parameter_guard';

	const emit = async (output: unknown) => {
		const body = {
			delivery_id: 'd1',
			survey_id: 's1',
			response: { response_id: 'r1', answers_flat: {}, answers: [] },
		};
		const rawBody = Buffer.from(JSON.stringify(body));
		const timestamp = String(Math.floor(Date.now() / 1000));
		const digest = createHmac('sha256', SECRET)
			.update(`${timestamp}.`)
			.update(rawBody)
			.digest('hex');

		return await trigger.webhook.call({
			...context({ output, options: {} }),
			// A real signature: the parameter is read after the delivery is
			// verified, so an unsigned request would be answered 401 and never
			// reach the branch under test.
			getWorkflowStaticData: () => ({ secret: SECRET }),
			getHeaderData: () => ({ 'x-empirioai-signature': `t=${timestamp},v1=${digest}` }),
			getRequestObject: () => ({ rawBody }),
			getBodyData: () => body,
			getResponseObject: () => ({ status: () => ({ json: () => undefined }) }),
			helpers: { returnJsonArray: (json: unknown) => [{ json }] },
		} as never);
	};

	it('still emits flat answers and the full payload', async () => {
		expect(await emit('flat')).toMatchObject({
			workflowData: [[{ json: { response_id: 'r1' } }]],
		});
		expect(await emit('full')).toMatchObject({
			workflowData: [[{ json: { delivery_id: 'd1' } }]],
		});
	});

	it.each(['={{ "flat" }}', '{{ "flat" }}', 'Flat', 'FULL', '', 0, true, [], {}, null])(
		'refuses %j rather than falling back to the full payload',
		async (value) => {
			await expect(emit(value)).rejects.toThrow(/"Output"/);
		},
	);
});

describe('trigger — Include Unanswered Questions', () => {
	const trigger = new EmpirioAiTrigger();
	const SECRET = 'whsec_include_unanswered';

	/**
	 * One answered question and one skipped one. With the option on the item
	 * carries both keys; with it off, only the answered one — which is the whole
	 * difference the toggle is there to make.
	 */
	/** Stands for "the author never added this collection option". */
	const ABSENT = Symbol('absent');

	const emit = async (includeUnanswered: unknown) => {
		const body = {
			delivery_id: 'd1',
			survey_id: 's1',
			response: {
				response_id: 'r1',
				answers_flat: { q_text: 'Ja' },
				answers: [
					{ question_id: 'q_text', question_title: 'Zufrieden?', value: 'Ja' },
					{ question_id: 'q_skip', question_title: 'Warum?', value: null },
				],
			},
		};
		const rawBody = Buffer.from(JSON.stringify(body));
		const timestamp = String(Math.floor(Date.now() / 1000));
		const digest = createHmac('sha256', SECRET)
			.update(`${timestamp}.`)
			.update(rawBody)
			.digest('hex');

		const result = (await trigger.webhook.call({
			...context({
				output: 'flat',
				// A collection option the author never added is simply absent, so
				// the dotted path resolves to the reader's own fallback.
				options: includeUnanswered === ABSENT ? {} : { includeUnanswered },
				...(includeUnanswered === ABSENT ? {} : { 'options.includeUnanswered': includeUnanswered }),
			}),
			getWorkflowStaticData: () => ({ secret: SECRET }),
			getHeaderData: () => ({ 'x-empirioai-signature': `t=${timestamp},v1=${digest}` }),
			getRequestObject: () => ({ rawBody }),
			getBodyData: () => body,
			getResponseObject: () => ({ status: () => ({ json: () => undefined }) }),
			helpers: { returnJsonArray: (json: unknown) => [{ json }] },
		} as never)) as { workflowData: Array<Array<{ json: Record<string, unknown> }>> };

		return Object.keys(result.workflowData[0][0].json);
	};

	it('still holds the key set open when the option is on, and not when it is off', async () => {
		expect(await emit(true)).toContain('Warum?');
		expect(await emit(false)).not.toContain('Warum?');
	});

	/**
	 * This was the last toggle in the package read as `options.includeUnanswered
	 * === true`. Stored as the string `"yes"` it silently switched the option
	 * *off* — the item came back without the unanswered keys and the trigger
	 * reported success. It fails closed, which is the safe direction, but the
	 * option exists precisely to keep a downstream spreadsheet's columns
	 * aligned, and silently dropping them is the failure it promises to prevent.
	 */
	it.each(NOT_A_TOGGLE.map((value) => [value]))(
		'refuses %j rather than quietly switching itself off',
		async (value) => {
			await expect(emit(value)).rejects.toThrow(/Include Unanswered Questions/);
		},
	);

	// A collection option the author never added is absent, not hostile.
	it('treats the option as off when it was never added', async () => {
		expect(await emit(ABSENT)).not.toContain('Warum?');
	});
});
