/**
 * The trigger node's webhook lifecycle, against the running platform.
 *
 * `n8n execute` cannot activate a trigger, and the local instance serves its
 * webhook over http, which `survey_webhooks.endpoint_url` refuses at the DB
 * level (`CHECK (endpoint_url ~~ 'https://%')`). So the delivery leg cannot be
 * driven locally — but the three lifecycle calls the node makes to the API can,
 * and they are the half that speaks the contract.
 */
import { describe, expect, it } from 'vitest';

import { EmpirioAiTrigger } from '../nodes/EmpirioAiTrigger/EmpirioAiTrigger.node';
import { createMockContext } from './helpers';

const env = import.meta.env as Record<string, string | undefined>;
const BASE = env.EMPIRIO_LIVE_PLATFORM;
const KEY = env.EMPIRIO_LIVE_KEY;
const SURVEY_ID = env.EMPIRIO_LIVE_SURVEY;
const live = Boolean(BASE && KEY && SURVEY_ID);

/** A context whose HTTP helper really calls the platform. */
function liveContext(webhookUrl: string) {
	const ctx = createMockContext({
		parameters: { surveyId: { mode: 'id', value: SURVEY_ID }, authentication: 'apiKey', options: {} },
		webhookUrl,
		credentials: { baseUrl: `${BASE}/rest/v1`, apiKey: KEY },
	});
	const calls: string[] = [];
	ctx.context.helpers.httpRequestWithAuthentication = async (
		_credentialType: string,
		options: { method?: string; url?: string; body?: unknown; qs?: Record<string, unknown> },
	) => {
		calls.push(`${options.method ?? 'GET'} ${options.url}`);
		const url = new URL(options.url as string);
		for (const [k, v] of Object.entries(options.qs ?? {})) url.searchParams.set(k, String(v));
		const res = await fetch(url, {
			method: options.method ?? 'GET',
			headers: {
				Host: 'platform.empirio.ai',
				Authorization: `Bearer ${KEY}`,
				'Content-Type': 'application/json',
				'Idempotency-Key': crypto.randomUUID(),
			},
			body: options.body === undefined ? undefined : JSON.stringify(options.body),
		});
		const payload = await res.json();
		if (!res.ok) throw Object.assign(new Error(JSON.stringify(payload)), { statusCode: res.status });
		return payload;
	};
	return { ctx, calls };
}

describe.skipIf(!live)('the trigger registers, finds and removes its own webhook', () => {
	it('runs create → checkExists → delete against the API', async () => {
		// https, because the column refuses anything else — the same URL shape a
		// real n8n instance produces.
		const webhookUrl = `https://example.com/webhook/${crypto.randomUUID()}`;
		const methods = new EmpirioAiTrigger().webhookMethods.default;
		const { ctx, calls } = liveContext(webhookUrl);

		expect(await methods.checkExists.call(ctx.context)).toBe(false);
		expect(await methods.create.call(ctx.context)).toBe(true);
		expect(await methods.checkExists.call(ctx.context)).toBe(true);
		expect(await methods.delete.call(ctx.context)).toBe(true);
		expect(await methods.checkExists.call(ctx.context)).toBe(false);

		// Every call went through the API, not a fixture: three reads for the
		// three `checkExists`, one create and one delete.
		expect(calls.length).toBe(5);
		expect(calls.filter((c) => c.startsWith('POST'))).toHaveLength(1);
		expect(calls.filter((c) => c.startsWith('DELETE'))).toHaveLength(1);
	});
});
