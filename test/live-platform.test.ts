/**
 * Drives the node against a *running* platform.
 *
 * Every other test here asserts what the node builds. This one sends it: the
 * declarative routing resolves a URL and a method, the `preSend` actions build
 * the body, and the result goes to `http://127.0.0.1:7788` — the same handlers
 * Vercel runs. It is the only check that the node and the API agree about the
 * request *vocabulary*, which is exactly what a rename breaks: the suite stayed
 * green while `survey:update` sent `logic_rules`, a key the API had stopped
 * accepting, because nothing compared the two.
 *
 * Skipped unless `EMPIRIO_LIVE_PLATFORM` and `EMPIRIO_LIVE_KEY` are set, so it
 * costs nothing in CI. Run it with the local stack up:
 *
 *   EMPIRIO_LIVE_PLATFORM=http://127.0.0.1:7788 \
 *   EMPIRIO_LIVE_KEY=sk_local_… EMPIRIO_LIVE_SURVEY=<uuid> \
 *   npx vitest run test/live-platform.test.ts
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';

import { sleep, type IHttpRequestOptions, type INodeProperties, type PreSendAction } from 'n8n-workflow';

import { EmpirioAi } from '../nodes/EmpirioAi/EmpirioAi.node';
import { getQuestions } from '../nodes/EmpirioAi/QuestionOptions';
import { parseJsonIntoBody } from '../nodes/EmpirioAi/GenericFunctions';
import { createMockContext, resolveRequest } from './helpers';

// Through `import.meta.env`, not `process.env`. The node-cli lint applies its
// n8n-Cloud rules to every `.ts` in the package, tests included, and both the
// `process` global and a `node:process` import are refused there — a community
// node may not read the host's environment or carry a dependency. Vitest
// populates `import.meta.env` from the process environment, so this reads the
// same three variables without reaching for either, and the cloud rules stay
// on for the whole package rather than being switched off for the test tree.
const liveEnv = import.meta.env as Record<string, string | undefined>;
const BASE = liveEnv.EMPIRIO_LIVE_PLATFORM;
const KEY = liveEnv.EMPIRIO_LIVE_KEY;
const SURVEY_ID = liveEnv.EMPIRIO_LIVE_SURVEY;
const live = Boolean(BASE && KEY && SURVEY_ID);

const { properties } = new EmpirioAi().description;
let nextWriteAt = 0;

async function send(method: string, url: string, body?: unknown) {
	// Keep headroom under the account's 20 writes/minute for fixture setup and
	// the trigger lifecycle. A throttled response must fail, never count as coverage.
	if (method !== 'GET') {
		await sleep(Math.max(0, nextWriteAt - Date.now()));
		nextWriteAt = Date.now() + 4000;
	}
	const res = await fetch(`${BASE}/rest/v1${url}`, {
		method,
		headers: {
			Host: 'platform.empirio.ai',
			Authorization: `Bearer ${KEY}`,
			'Content-Type': 'application/json',
			'Idempotency-Key': randomUUID(),
		},
		body: body === undefined ? undefined : JSON.stringify(body),
	});
	const payload = (await res.json()) as {
		ok?: boolean;
		data?: Record<string, unknown>;
		error?: { code?: string; message?: string };
	};
	expect([200, 400], `${method} ${url}: HTTP ${res.status}`).toContain(res.status);
	expect(payload.ok).toBe(res.status === 200);
	if (res.status === 400) expect(payload.error?.code).toBe('validation_error');
	expect(payload.error?.message ?? '').not.toMatch(
		/unrecognized (?:key|field)|unknown (?:key|field)/i,
	);
	return payload;
}

/** Run one field's `preSend` the way n8n does, and return the body it built. */
async function bodyFrom(
	fieldPath: string,
	value: unknown,
	action: ReturnType<typeof parseJsonIntoBody>,
) {
	const context = {
		getNodeParameter: (name: string) => (name === fieldPath ? value : undefined),
		getNode: () => ({ name: 'empirio.ai' }),
	};
	const options = await action.call(context as never, { body: {} } as never);
	return options.body as Record<string, unknown>;
}

describe.skipIf(!live)('the node speaks the vocabulary the running API accepts', () => {
	it('survey:get returns the complete draft and published definitions without client shaping', async () => {
		const { method, url } = resolveRequest(properties, 'survey', 'get', { surveyId: SURVEY_ID });
		const res = await send(method, url.replace('{{$parameter.surveyId}}', SURVEY_ID!));
		expect(res.error?.message).toBeUndefined();
		expect(res.data).toHaveProperty('draft.questions');
		expect(res.data).toHaveProperty('draft.metadata');
		expect(res.data).toHaveProperty('published');
		expect(properties.some((property) => property.name === 'output')).toBe(false);
		expect(properties.some((property) => property.name === 'outputFields')).toBe(false);
	});

	it('loads analytics question choices from the published definition only', async () => {
		const context = {
			getCurrentNodeParameter: (name: string) => {
				if (name === 'surveyId') return SURVEY_ID;
				if (name === 'operation') return 'getAggregates';
				return undefined;
			},
			getNodeParameter: (name: string, fallback?: unknown) =>
				name === 'authentication' ? 'apiKey' : fallback,
			getCredentials: async () => ({ baseUrl: `${BASE}/rest/v1` }),
			getNode: () => ({ name: 'empirio.ai' }),
			helpers: {
				httpRequestWithAuthentication: async (
					_credentialType: string,
					options: { url?: string },
				) => {
					const response = await fetch(options.url!, {
						headers: {
							Host: 'platform.empirio.ai',
							Authorization: `Bearer ${KEY}`,
						},
					});
					return await response.json();
				},
			},
		};

		const choices = await getQuestions.call(context as never);
		const survey = await send('GET', `/surveys/${SURVEY_ID}`);
		const published = survey.data?.published as {
			questions?: Array<{ question_id: string; question: string; type: string }>;
		} | null;
		const expected = (published?.questions ?? []).filter(
			(question) => question.question_id && question.type !== 'content',
		);
		expect(choices.map((choice) => choice.value)).toEqual(
			expected.map((question) => question.question_id),
		);
		expect(choices.map((choice) => choice.name)).toEqual(
			expected.map((question) => question.question || question.question_id),
		);
	});

	it('survey:update sends a logic-rule body the API accepts', async () => {
		const action = parseJsonIntoBody(
			'updateFields.logicRuleOperations',
			'logic_rule_operations',
			'Logic Rule Operations',
			'array',
		);
		// A real operation, not an empty list: the node refuses an empty one itself,
		// before anything is sent, so an empty list would test the node's own guard
		// rather than the vocabulary the API accepts.
		const built = await bodyFrom(
			'updateFields.logicRuleOperations',
			'[{"op":"delete","rule_id":"rule-does-not-exist"}]',
			action,
		);
		expect(Object.keys(built)).toEqual(['logic_rule_operations']);

		const res = await send('PATCH', `/surveys/${SURVEY_ID}`, { mode: 'manual', ...built });
		// The rule id is deliberately unknown, so a refusal is expected — the
		// assertion is about *which* refusal. "Unrecognized key" would mean the
		// node and the API disagree about the field's name; "rule_id … not found"
		// means they agree and the request reached the operation.
		expect(res.error?.message ?? '').not.toContain('Unrecognized key');
		expect(res.error?.message ?? '').toContain('rule_id');
	});

	it('every write key the node can send is one the API knows', async () => {
		const updateFields = properties.find(
			(p) =>
				p.name === 'updateFields' &&
				(p.displayOptions?.show?.operation as string[])?.includes('update'),
		);
		const options = (updateFields?.options ?? []) as Array<Record<string, unknown>>;

		// Nonblank samples exercise every route. Some references
		// are intentionally nonexistent: a domain validation refusal still proves
		// the key was recognized, while transport/auth/schema-key errors must fail.
		// Keep Current, which shows both the quiz and the live options.
		const mode = {
			surveyMode: '',
			quiz: {
				timeLimitSeconds: 'none',
				reveal: 'end',
				showScore: false,
				passThreshold: 50,
				passedText: 'local',
				failedText: 'local',
			},
			live: {
				durationSeconds: 'none',
				showRoomCode: false,
				presentationBeforeParticipation: false,
				presentationAfterParticipation: false,
			},
		};
		const participation = {
			schedule: { startAt: 'null', endAt: 'null' },
			responseLimit: { enabled: true, maxResponses: 20, closedText: 'local' },
			oncePerBrowser: { enabled: false },
		};
		const notifications = {
			newResponse: { enabled: true, frequency: 'daily', recipientUserIds: [] },
			confirmation: { enabled: true, subject: 'local', body: 'local' },
		};
		const urlParams = {
			incoming: { parameters: { parameter: [{ name: 'source' }] } },
			outgoing: {
				action: 'redirect',
				delaySeconds: 3,
				parameters: { parameter: [{ name: 'source', source: 'url_param', urlParameter: 'source' }] },
			},
		};
		const SAMPLES: Record<string, unknown> = {
			welcomePage: { title: 'x' },
			questionOperations: '[{"op":"delete","question_id":"q"}]',
			optionOperations: '[{"op":"delete","question_id":"q","option_id":"o"}]',
			endPage: { title: 'x', settings: { showTitle: true, buttonAction: 'redirect', redirectDelaySeconds: 3 } },
			appearance: {
				branding: { logoUrl: 'null', hideBranding: false, primaryColor: '#0EA5E9' },
				template: 'modern',
				displayMode: 'pages',
				additionalOptions: { showProgress: false, showQuestionNumbers: false },
			},
			logicRuleOperations: '[{"op":"delete","rule_id":"r"}]',
			settings: {
				mode,
				general: { title: 'local', autoAdvance: false },
				participation,
				language: { masterLocale: 'en-US', multiLanguageEnabled: false, additionalLocales: 'de-DE' },
				notifications,
				urlParams,
			},
			translations: '{"metadata":{"en-US":{"title":"x"}}}',
			share: {},
		};

		// The body is *built*, not guessed. Deriving keys from `routing.send.property`
		// missed two whole classes: a `preSend` that writes the body directly
		// contributes no name at all — `setLogoUrlIntoBody` writes `appearance.branding.logo_url`
		// and would have gone unswept — and a dotted property was only ever checked
		// to its first segment, so a slip in the key after it passed.
		const leaves = new Map<string, unknown>();
		const walk = (node: Record<string, unknown>, prefix: string[]) => {
			for (const [key, value] of Object.entries(node)) {
				const path = [...prefix, key];
				if (value && typeof value === 'object' && !Array.isArray(value))
					walk(value as Record<string, unknown>, path);
				else leaves.set(path.join('.'), value);
			}
		};
		const { context } = createMockContext({
			parameters: { mode: 'manual', updateFields: SAMPLES },
		});
		const build = async (option: INodeProperties, parameterPath: string[]) => {
			const send = option.routing?.send;
			const value = parameterPath.reduce<unknown>(
				(node, key) => (node as Record<string, unknown> | undefined)?.[key],
				SAMPLES,
			);
			// Each route starts fresh, so no route can overwrite another's keys and
			// silently remove them from coverage.
			let request: IHttpRequestOptions = { url: '', body: {} };
			const property = option.routing?.send?.property as string | undefined;
			if (send)
				expect(value, `no sample for updateFields.${parameterPath.join('.')}`).toBeDefined();
			if (typeof property === 'string') {
				const path = property.split('.');
				let cursor = request.body as Record<string, unknown>;
				for (const segment of path.slice(0, -1)) {
					cursor[segment] ??= {};
					cursor = cursor[segment] as Record<string, unknown>;
				}
				cursor[path[path.length - 1]] = value;
			} else
				for (const action of (send?.preSend ?? []) as PreSendAction[])
					request = await action.call(context, request);
			walk(request.body as Record<string, unknown>, []);
			for (const child of option.options ?? [])
				if ('displayName' in child)
					await build(child as INodeProperties, [...parameterPath, child.name]);
		};
		for (const option of options)
			await build(option as unknown as INodeProperties, [option.name as string]);
		// One leaf per update field at least, and the sections contribute several.
		expect(leaves.size).toBeGreaterThanOrEqual(options.length);
		for (const path of [
			'appearance.branding.logo_url',
			'appearance.branding.primary_color',
			'appearance.display_mode',
			'appearance.additional_options.show_progress',
			'settings.general.title',
			'settings.participation.schedule.end_at',
			'settings.participation.once_per_browser.enabled',
			'settings.language.master_locale',
			'settings.notifications.new_response.enabled',
			'settings.notifications.confirmation.subject',
			'settings.url_params.incoming.parameters',
			'settings.url_params.outgoing.action',
			'settings.url_params.outgoing.parameters',
			'end_page.settings.show_title',
			'settings.mode.quiz.pass_threshold',
			'settings.mode.live.presentation_before_participation',
			'settings.mode.live.presentation_after_participation',
		])
			expect(leaves.has(path), `missing routed leaf ${path}`).toBe(true);

		for (const [path, value] of leaves) {
			const segments = path.split('.');
			const payload: Record<string, unknown> = { mode: 'manual' };
			let cursor = payload;
			for (const segment of segments.slice(0, -1)) {
				cursor[segment] = {};
				cursor = cursor[segment] as Record<string, unknown>;
			}
			cursor[segments[segments.length - 1]] = value;
			const res = await send('PATCH', `/surveys/${SURVEY_ID}`, payload);
			expect(res.error?.message ?? '', `the API does not know \`${path}\``).not.toContain(
				'Unrecognized key',
			);
		}
	}, 300_000);
});

describe('live API response checks', () => {
	afterEach(() => vi.unstubAllGlobals());
	it.each([401, 403, 404, 429, 500, 503])(
		'does not count HTTP %s as vocabulary coverage',
		async (status) => {
			vi.stubGlobal(
				'fetch',
				vi.fn(
					async () =>
						new Response(
							JSON.stringify({
								ok: false,
								error: { code: 'request_failed', message: 'Request failed' },
							}),
							{ status },
						),
				),
			);
			await expect(send('GET', '/surveys/test')).rejects.toThrow();
		},
	);
	it.each([
		[200, { ok: false, error: { code: 'validation_error', message: 'Unexpected failure' } }],
		[400, { ok: false, error: { code: 'query_error', message: 'Query failed' } }],
		[
			400,
			{
				ok: false,
				error: { code: 'validation_error', message: 'Unrecognized fields in appearance.' },
			},
		],
	])('rejects misleading status/envelope pairs %s %j', async (status, payload) => {
		vi.stubGlobal(
			'fetch',
			vi.fn(async () => new Response(JSON.stringify(payload), { status: status as number })),
		);
		await expect(send('GET', '/surveys/test')).rejects.toThrow();
	});
	it.each([
		[200, { ok: true, data: { id: 'test' } }],
		[400, { ok: false, error: { code: 'validation_error', message: 'rule_id r not found.' } }],
	])('keeps actual successful or business-validation replies %s', async (status, payload) => {
		vi.stubGlobal(
			'fetch',
			vi.fn(async () => new Response(JSON.stringify(payload), { status: status as number })),
		);
		await expect(send('GET', '/surveys/test')).resolves.toEqual(payload);
	});
});
