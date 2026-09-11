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
import { describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';

import type { PreSendAction } from 'n8n-workflow';

import { EmpirioAi } from '../nodes/EmpirioAi/EmpirioAi.node';
import { getQuestions } from '../nodes/EmpirioAi/QuestionOptions';
import { parseJsonIntoBody } from '../nodes/EmpirioAi/GenericFunctions';
import { resolveRequest } from './helpers';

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

async function send(method: string, url: string, body?: unknown) {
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
	return (await res.json()) as {
		ok?: boolean;
		data?: Record<string, unknown>;
		error?: { message?: string };
	};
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

		// A sample per field, shaped so the routing runs. The value never has to be
		// *valid* — the sweep is about the key, and the API is asked with a value it
		// refuses on type — but a `preSend` will not write anything for a blank.
		const SAMPLES: Record<string, unknown> = {
			description: 'x',
			displayMode: 'all',
			endPage: { title: 'x' },
			logicRuleOperations: '[{"op":"delete","rule_id":"r"}]',
			logoUrl: 'a/b/c.png',
			optionOperations: '[{"op":"delete","question_id":"q","option_id":"o"}]',
			primaryColor: '#0EA5E9',
			questionOperations: '[{"op":"delete","question_id":"q"}]',
			scheduleEnd: 'not-an-instant',
			scheduleStart: 'not-an-instant',
			settings: { showProgress: true },
			template: 'forest',
			title: 'x',
			translations: '{"metadata":{"en-US":{"title":"x"}}}',
			welcomePage: { title: 'x' },
		};

		// The body is *built*, not guessed. Deriving keys from `routing.send.property`
		// missed two whole classes: a `preSend` that writes the body directly
		// contributes no name at all — `setLogoUrlIntoBody` writes `design.logo_url`
		// and would have gone unswept, which is exactly the field this changeset
		// added — and a dotted property was only ever checked to its first segment,
		// so a `metadata.descr` slip read as `metadata` and passed.
		const body: Record<string, unknown> = {};
		for (const option of options) {
			const name = option.name as string;
			const value = SAMPLES[name];
			expect(value, `no sample for updateFields.${name}`).toBeDefined();
			const property = option.routing?.send?.property as string | undefined;
			if (typeof property === 'string') {
				const path = property.split('.');
				let cursor = body;
				for (const segment of path.slice(0, -1)) {
					cursor[segment] ??= {};
					cursor = cursor[segment] as Record<string, unknown>;
				}
				cursor[path[path.length - 1]] = value;
				continue;
			}
			for (const action of (option.routing?.send?.preSend ?? []) as PreSendAction[]) {
				const context = {
					getNodeParameter: (n: string) => (n === `updateFields.${name}` ? value : undefined),
					getNode: () => ({ name: 'empirio.ai' }),
				};
				const out = await action.call(context as never, { body } as never);
				Object.assign(body, out.body as Record<string, unknown>);
			}
		}

		// Every leaf, not every root: `design.logo_url` has to be asked for by its
		// full path or the misspelling one level in survives the sweep.
		const leaves: Array<[string, unknown]> = [];
		const walk = (node: Record<string, unknown>, prefix: string[]) => {
			for (const [key, value] of Object.entries(node)) {
				const path = [...prefix, key];
				if (value && typeof value === 'object' && !Array.isArray(value))
					walk(value as Record<string, unknown>, path);
				else leaves.push([path.join('.'), value]);
			}
		};
		walk(body, []);
		// One leaf per update field at least, and the sections contribute several.
		expect(leaves.length).toBeGreaterThanOrEqual(options.length);
		expect(leaves.map(([path]) => path)).toContain('design.logo_url');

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
	});
});
