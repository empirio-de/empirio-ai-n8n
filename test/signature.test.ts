import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';

import { EmpirioAiTrigger } from '../nodes/EmpirioAiTrigger/EmpirioAiTrigger.node';
import { verifyWebhookSignature } from '../nodes/shared/signature';
import { createMockContext } from './helpers';

const SECRET = 'a'.repeat(64);

const DELIVERY = {
	event: 'survey.response.submitted',
	delivery_id: 'dlv_123',
	survey_id: '3f8d4b21-7a95-4c6e-89b1-2d5e7f1c9a34',
	survey_title: 'Customer Satisfaction Q1',
	responded_at: '2026-04-05T14:22:31.000Z',
	response: {
		response_id: 'resp_abc123',
		duration_seconds: 187,
		response_locale: 'de-DE',
		ended_by_logic: false,
		answers: [{ question_id: 'q-1', question_title: 'Color?', question_type: 'multiple-choice', value: 'Blue' }],
		answers_flat: { 'q-1': 'Blue' },
	},
};

const RAW_BODY = JSON.stringify(DELIVERY);

function sign(body: string, secret: string): string {
	return `sha256=${createHmac('sha256', secret).update(body).digest('hex')}`;
}

describe('verifyWebhookSignature', () => {
	it('accepts a signature produced with the webhook secret', () => {
		expect(verifyWebhookSignature(Buffer.from(RAW_BODY), sign(RAW_BODY, SECRET), SECRET)).toBe(
			true,
		);
	});

	it('accepts a raw body handed over as a string', () => {
		expect(verifyWebhookSignature(RAW_BODY, sign(RAW_BODY, SECRET), SECRET)).toBe(true);
	});

	it('rejects a signature computed with a different secret', () => {
		expect(verifyWebhookSignature(RAW_BODY, sign(RAW_BODY, 'b'.repeat(64)), SECRET)).toBe(false);
	});

	it('rejects a body that was modified after signing', () => {
		const signature = sign(RAW_BODY, SECRET);
		const tampered = RAW_BODY.replace('"Blue"', '"Red"');

		expect(tampered).not.toBe(RAW_BODY);
		expect(verifyWebhookSignature(tampered, signature, SECRET)).toBe(false);
	});

	it('rejects a missing, misprefixed or malformed signature header', () => {
		expect(verifyWebhookSignature(RAW_BODY, undefined, SECRET)).toBe(false);
		expect(verifyWebhookSignature(RAW_BODY, '', SECRET)).toBe(false);
		expect(
			verifyWebhookSignature(RAW_BODY, sign(RAW_BODY, SECRET).slice('sha256='.length), SECRET),
		).toBe(false);
		expect(verifyWebhookSignature(RAW_BODY, `sha512=${'0'.repeat(64)}`, SECRET)).toBe(false);
		expect(verifyWebhookSignature(RAW_BODY, `sha256=${'z'.repeat(64)}`, SECRET)).toBe(false);
		expect(verifyWebhookSignature(RAW_BODY, `sha256=${'0'.repeat(63)}`, SECRET)).toBe(false);
	});

	it('rejects everything when no secret is stored', () => {
		expect(verifyWebhookSignature(RAW_BODY, sign(RAW_BODY, ''), '')).toBe(false);
	});
});

function createWebhookContext(signature: string | undefined, output: string, secret = SECRET) {
	const { context } = createMockContext({
		parameters: { output },
		staticData: { secret },
	});

	// Captures what the node answers the caller with — empirio reads the status
	// code to decide between "delivered" and "retry", so it is part of the
	// contract, not a detail.
	const sent: { status?: number; body?: unknown } = {};
	context.getHeaderData = () => (signature === undefined ? {} : { 'x-empirio-signature': signature });
	context.getRequestObject = () => ({ rawBody: Buffer.from(RAW_BODY) });
	context.getBodyData = () => JSON.parse(RAW_BODY);
	context.getResponseObject = () => ({
		status(code: number) {
			sent.status = code;
			return this;
		},
		json(body: unknown) {
			sent.body = body;
			return this;
		},
	});

	return { context, sent };
}

describe('EmpirioTrigger.webhook', () => {
	const trigger = new EmpirioAiTrigger();

	// A 2xx tells empirio the delivery succeeded and it never retries, so a
	// rejected signature has to answer 401 — otherwise a secret that has fallen
	// out of step discards every response while both sides look healthy.
	it('rejects a delivery whose signature does not match with 401', async () => {
		const { context, sent } = createWebhookContext(sign(RAW_BODY, 'c'.repeat(64)), 'full');

		await expect(trigger.webhook.call(context)).resolves.toEqual({ noWebhookResponse: true });
		expect(sent.status).toBe(401);
	});

	it('rejects a delivery with no signature header with 401', async () => {
		const { context, sent } = createWebhookContext(undefined, 'full');

		await expect(trigger.webhook.call(context)).resolves.toEqual({ noWebhookResponse: true });
		expect(sent.status).toBe(401);
	});

	it('emits the full delivery when the signature matches', async () => {
		const { context } = createWebhookContext(sign(RAW_BODY, SECRET), 'full');

		const result = await trigger.webhook.call(context);

		expect(result.workflowData?.[0][0].json).toEqual(DELIVERY);
	});

	it('emits the flat answers together with the response metadata', async () => {
		const { context } = createWebhookContext(sign(RAW_BODY, SECRET), 'flat');

		const result = await trigger.webhook.call(context);
		const json = result.workflowData?.[0][0].json as Record<string, unknown>;

		expect(json).toEqual({
			delivery_id: 'dlv_123',
			survey_id: '3f8d4b21-7a95-4c6e-89b1-2d5e7f1c9a34',
			survey_title: 'Customer Satisfaction Q1',
			responded_at: '2026-04-05T14:22:31.000Z',
			response_id: 'resp_abc123',
			response_locale: 'de-DE',
			duration_seconds: 187,
			ended_by_logic: false,
			'q-1': 'Blue',
		});
		expect(json).not.toHaveProperty('answers');
	});

	it('fails loudly when no signing secret is stored', async () => {
		const { context } = createWebhookContext(sign(RAW_BODY, SECRET), 'full', '');

		await expect(trigger.webhook.call(context)).rejects.toThrow(/signing secret/i);
	});

	it('rejects a delivery whose raw body n8n did not capture', () => {
		// n8n types `rawBody` as always present, but it is only filled for the
		// content types its parser handles. Without the bytes there is nothing to
		// verify, and passing undefined through to createHmac would throw a 500.
		expect(verifyWebhookSignature(undefined, sign(RAW_BODY, SECRET), SECRET)).toBe(false);
	});
});
