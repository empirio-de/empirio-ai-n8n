import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';

import { EmpirioAiTrigger } from '../nodes/EmpirioAiTrigger/EmpirioAiTrigger.node';
import { FLAT_ENVELOPE_KEYS } from '../nodes/shared/flat-answers';
import { verifyWebhookSignature } from '../nodes/shared/signature';
import responseOutput from './fixtures/response-output.json';
import { createMockContext } from './helpers';

const SECRET = 'a'.repeat(64);

const DELIVERY = {
	event: 'survey.response.submitted',
	delivery_id: 'dlv_123',
	survey_id: '3f8d4b21-7a95-4c6e-89b1-2d5e7f1c9a34',
	survey_title: 'Customer Satisfaction Q1',
	survey_version: 7,
	completed_at: '2026-04-05T14:22:31.000Z',
	response: {
		response_id: 'resp_abc123',
		duration_seconds: 187,
		locale: 'de-DE',
		ended_by_logic: false,
		answers: [
			{
				question_id: 'q-1',
				question_title: 'Color?',
				question_type: 'single-choice',
				selected_option_id: 'opt_blue',
				value: 'Blue',
			},
			// Answered by nobody — the cell list always carries every question,
			// which is what `Include Unanswered Questions` reads.
			{
				question_id: 'q-2',
				question_title: 'Comments?',
				question_type: 'text',
				value: null,
			},
		],
		answers_flat: { 'q-1': 'Blue' },
	},
};

const RAW_BODY = JSON.stringify(DELIVERY);

/** The survey-mode fields of a delivery, as `docs/platform/webhook.md` documents them. */
const QUIZ_METADATA = {
	survey_mode: 'quiz',
	session_id: '6a1f2c84-9b3d-4e57-8c21-7f0a5d3b9e64',
	session_name: 'Monday class',
	url_params: { source: 'newsletter' },
	quiz_result: { score: 8, max_score: 10, percentage: 80, passed: true, definition_version: 7 },
};

/** Builds the `t=<unix>,v1=<hex>` header empirio.ai sends. */
function sign(body: string, secret: string, atSeconds?: number): string {
	const t = String(atSeconds ?? Math.floor(Date.now() / 1000));
	const digest = createHmac('sha256', secret).update(`${t}.`).update(body).digest('hex');
	return `t=${t},v1=${digest}`;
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

	it('rejects a missing, malformed or retired signature header', () => {
		const now = Math.floor(Date.now() / 1000);
		expect(verifyWebhookSignature(RAW_BODY, undefined, SECRET)).toBe(false);
		expect(verifyWebhookSignature(RAW_BODY, '', SECRET)).toBe(false);
		// The retired body-only format must not be accepted any more.
		const legacy = `sha256=${createHmac('sha256', SECRET).update(RAW_BODY).digest('hex')}`;
		expect(verifyWebhookSignature(RAW_BODY, legacy, SECRET)).toBe(false);
		expect(verifyWebhookSignature(RAW_BODY, `t=${now},v1=${'z'.repeat(64)}`, SECRET)).toBe(false);
		expect(verifyWebhookSignature(RAW_BODY, `t=${now},v1=${'0'.repeat(63)}`, SECRET)).toBe(false);
		expect(verifyWebhookSignature(RAW_BODY, `v1=${'0'.repeat(64)}`, SECRET)).toBe(false);
		expect(verifyWebhookSignature(RAW_BODY, `t=notanumber,v1=${'0'.repeat(64)}`, SECRET)).toBe(
			false,
		);
	});

	// The reason the timestamp is signed at all: without it, a delivery captured
	// from a proxy log or a shared endpoint stays valid indefinitely.
	it('rejects a correctly signed delivery that is too old', () => {
		const now = Math.floor(Date.now() / 1000);
		expect(
			verifyWebhookSignature(RAW_BODY, sign(RAW_BODY, SECRET, now - 3600), SECRET, {
				nowSeconds: now,
			}),
		).toBe(false);
	});

	it('rejects a timestamp from the future', () => {
		const now = Math.floor(Date.now() / 1000);
		expect(
			verifyWebhookSignature(RAW_BODY, sign(RAW_BODY, SECRET, now + 3600), SECRET, {
				nowSeconds: now,
			}),
		).toBe(false);
	});

	it('accepts a delivery inside the tolerance window', () => {
		const now = Math.floor(Date.now() / 1000);
		expect(
			verifyWebhookSignature(RAW_BODY, sign(RAW_BODY, SECRET, now - 60), SECRET, {
				nowSeconds: now,
			}),
		).toBe(true);
	});

	it('rejects everything when no secret is stored', () => {
		expect(verifyWebhookSignature(RAW_BODY, sign(RAW_BODY, ''), '')).toBe(false);
	});
});

function createWebhookContext(
	signature: string | undefined,
	output: string,
	secret = SECRET,
	options: Record<string, unknown> = {},
	rawBody = RAW_BODY,
) {
	const { context } = createMockContext({
		parameters: { output, options },
		staticData: { secret },
	});

	// Captures what the node answers the caller with — empirio reads the status
	// code to decide between "delivered" and "retry", so it is part of the
	// contract, not a detail.
	const sent: { status?: number; body?: unknown } = {};
	context.getHeaderData = () =>
		signature === undefined ? {} : { 'x-empirioai-signature': signature };
	context.getRequestObject = () => ({ rawBody: Buffer.from(rawBody) });
	context.getBodyData = () => JSON.parse(rawBody);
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

	it('has one node version and keeps the internal name the node panel merges on', () => {
		expect(trigger.description.version).toBe(2);
		expect(trigger.description.name).toBe('empirioAiTrigger');
	});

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

	it('emits the flat answers keyed by question title, with the response metadata', async () => {
		const { context } = createWebhookContext(sign(RAW_BODY, SECRET), 'flat');

		const result = await trigger.webhook.call(context);
		const json = result.workflowData?.[0][0].json as Record<string, unknown>;

		expect(json).toEqual({
			event: 'survey.response.submitted',
			delivery_id: 'dlv_123',
			survey_id: '3f8d4b21-7a95-4c6e-89b1-2d5e7f1c9a34',
			survey_title: 'Customer Satisfaction Q1',
			survey_version: 7,
			completed_at: '2026-04-05T14:22:31.000Z',
			response_id: 'resp_abc123',
			locale: 'de-DE',
			duration_seconds: 187,
			ended_by_logic: false,
			answers_flat: { 'q-1': 'Blue' },
			'Color?': 'Blue',
		});
		expect(json).not.toHaveProperty('answers');
		expect(json).not.toHaveProperty('q-1');
	});

	it('adds the unanswered questions when the option is set', async () => {
		const { context } = createWebhookContext(sign(RAW_BODY, SECRET), 'flat', SECRET, {
			includeUnanswered: true,
		});

		const result = await trigger.webhook.call(context);
		const json = result.workflowData?.[0][0].json as Record<string, unknown>;

		expect(json['Color?']).toBe('Blue');
		expect(json['Comments?']).toBeNull();
	});

	it('reserves exactly the envelope keys it actually emits', async () => {
		// FLAT_ENVELOPE_KEYS is what stops a question title from overwriting a
		// metadata field. If the node gains an envelope key and the list is not
		// updated, that protection quietly stops covering it — so derive the
		// envelope from a real delivery rather than trusting the constant. A
		// quiz response given in a live session, with an A/B assignment and its
		// seen time added, carries every key there is.
		const bare = JSON.stringify({
			...DELIVERY,
			response: { ...DELIVERY.response, ...QUIZ_METADATA, ab_assignment: { abt_offer: 'abg_b' }, ab_seen: { abt_offer: '2026-11-12T10:00:00.000Z' }, answers: [], answers_flat: {} },
		});
		const { context } = createWebhookContext(sign(bare, SECRET), 'flat', SECRET, {}, bare);

		const result = await trigger.webhook.call(context);
		const json = result.workflowData?.[0][0].json as Record<string, unknown>;

		expect(Object.keys(json).sort()).toEqual([...FLAT_ENVELOPE_KEYS].sort());
	});

	it('passes delivery fields it does not know through, lifted to the root', async () => {
		// A field the API adds later has to arrive without a node release, so the
		// flat item is the delivery minus what it rewrites, not a fixed list. A
		// question titled like such a field still gets the suffix.
		const body = JSON.stringify({
			...DELIVERY,
			channel: 'embed',
			response: {
				...DELIVERY.response,
				started_at: '2026-04-05T14:19:24.000Z',
				answers: [
					...DELIVERY.response.answers,
					{ question_id: 'q-3', question_title: 'started_at', value: 'Morning' },
				],
				answers_flat: { 'q-1': 'Blue', 'q-3': 'Morning' },
				answers_by_title: { 'Color?': 'Blue', started_at: 'Morning' },
			},
		});
		const { context } = createWebhookContext(sign(body, SECRET), 'flat', SECRET, {}, body);

		const json = (await trigger.webhook.call(context)).workflowData?.[0][0].json as Record<
			string,
			unknown
		>;

		expect(json).toMatchObject({
			event: 'survey.response.submitted',
			channel: 'embed',
			started_at: '2026-04-05T14:19:24.000Z',
			'started_at (2)': 'Morning',
			'Color?': 'Blue',
		});
		expect(json).not.toHaveProperty('response');
		expect(json).not.toHaveProperty('answers');
		expect(json).not.toHaveProperty('answers_by_title');
	});

	it('adds the survey mode, live session, URL parameters and quiz grade as flat keys', async () => {
		const body = JSON.stringify({
			...DELIVERY,
			response: { ...DELIVERY.response, ...QUIZ_METADATA },
		});
		const { context } = createWebhookContext(sign(body, SECRET), 'flat', SECRET, {}, body);

		const json = (await trigger.webhook.call(context)).workflowData?.[0][0].json as Record<
			string,
			unknown
		>;

		expect(json).toMatchObject({
			survey_mode: 'quiz',
			session_id: '6a1f2c84-9b3d-4e57-8c21-7f0a5d3b9e64',
			session_name: 'Monday class',
			url_params: { source: 'newsletter' },
			quiz_score: 8,
			quiz_max_score: 10,
			quiz_percentage: 80,
			quiz_passed: true,
			quiz_definition_version: 7,
			quiz_result: QUIZ_METADATA.quiz_result,
			'Color?': 'Blue',
		});
	});

	it('keeps a null quiz grade as null keys, and leaves the keys out when there is no grade', async () => {
		const nullGrade = JSON.stringify({
			...DELIVERY,
			response: { ...DELIVERY.response, survey_mode: 'quiz', session_id: null, quiz_result: null },
		});
		const graded = (
			await trigger.webhook.call(
				createWebhookContext(sign(nullGrade, SECRET), 'flat', SECRET, {}, nullGrade).context,
			)
		).workflowData?.[0][0].json as Record<string, unknown>;
		expect(graded).toMatchObject({ session_id: null, quiz_score: null, quiz_passed: null });

		const plain = (
			await trigger.webhook.call(createWebhookContext(sign(RAW_BODY, SECRET), 'flat').context)
		).workflowData?.[0][0].json as Record<string, unknown>;
		for (const key of ['survey_mode', 'session_id', 'session_name', 'url_params', 'quiz_score']) {
			expect(plain).not.toHaveProperty(key);
		}
	});

	it('passes the survey-mode metadata through untouched in the full payload', async () => {
		const body = JSON.stringify({
			...DELIVERY,
			response: { ...DELIVERY.response, ...QUIZ_METADATA },
		});
		const { context } = createWebhookContext(sign(body, SECRET), 'full', SECRET, {}, body);

		const json = (await trigger.webhook.call(context)).workflowData?.[0][0].json as {
			response: Record<string, unknown>;
		};
		expect(json.response.quiz_result).toEqual(QUIZ_METADATA.quiz_result);
		expect(json.response.url_params).toEqual({ source: 'newsletter' });
	});

	it.each(responseOutput.cases)(
		'preserves structured output for $name',
		async ({ metadata }) => {
			const body = JSON.stringify({
				...DELIVERY,
				response: { ...DELIVERY.response, ...metadata, answers_flat: responseOutput.answers },
			});
			for (const output of ['flat', 'full']) {
				const { context } = createWebhookContext(sign(body, SECRET), output, SECRET, {}, body);
				const json = (await trigger.webhook.call(context)).workflowData?.[0][0].json as Record<
					string,
					unknown
				>;
				const response = output === 'flat' ? json : (json.response as Record<string, unknown>);
				expect(response.answers_flat).toEqual(responseOutput.answers);
				if ('quiz_result' in metadata) {
					expect(response).toHaveProperty('quiz_result', metadata.quiz_result);
				} else {
					expect(response).not.toHaveProperty('quiz_result');
				}
				if (output === 'flat') {
					for (const key of [
						'score',
						'max_score',
						'percentage',
						'passed',
						'definition_version',
					] as const) {
						if ('quiz_result' in metadata) {
							expect(json[`quiz_${key}`]).toEqual(metadata.quiz_result?.[key] ?? null);
						} else {
							expect(json).not.toHaveProperty(`quiz_${key}`);
						}
					}
				}
			}
		},
	);

	it('keeps question-ID mappings stable across a title change', async () => {
		for (const question_title of ['Original title', 'Renamed title']) {
			const body = JSON.stringify({
				...DELIVERY,
				response: {
					...DELIVERY.response,
					answers: [{ question_id: 'q-1', question_title }],
				},
			});
			const { context } = createWebhookContext(sign(body, SECRET), 'flat', SECRET, {}, body);
			const json = (await trigger.webhook.call(context)).workflowData?.[0][0].json;
			expect(json?.answers_flat).toEqual({ 'q-1': 'Blue' });
			expect(json?.[question_title]).toBe('Blue');
		}
	});

	it('keeps structured-field titles separate from metadata', async () => {
		const body = JSON.stringify({
			...DELIVERY,
			response: {
				...DELIVERY.response,
				...QUIZ_METADATA,
				answers_flat: { q_grade: 'My answer', q_answers: false },
				answers: [
					{ question_id: 'q_grade', question_title: 'quiz_result' },
					{ question_id: 'q_answers', question_title: 'answers_flat' },
				],
			},
		});
		const { context } = createWebhookContext(sign(body, SECRET), 'flat', SECRET, {}, body);
		const json = (await trigger.webhook.call(context)).workflowData?.[0][0].json;
		expect(json?.quiz_result).toEqual(QUIZ_METADATA.quiz_result);
		expect(json?.answers_flat).toEqual({ q_grade: 'My answer', q_answers: false });
		expect(json?.['quiz_result (2)']).toBe('My answer');
		expect(json?.['answers_flat (2)']).toBe(false);
	});

	it('reserves every envelope key, even without a grade', async () => {
		const answers = FLAT_ENVELOPE_KEYS.map((key, i) => ({
			question_id: `q-${i}`,
			question_title: key,
		}));
		const answers_flat = Object.fromEntries(answers.map(({ question_id }, i) => [question_id, i]));
		const body = JSON.stringify({
			...DELIVERY,
			response: { ...DELIVERY.response, answers, answers_flat },
		});
		const { context } = createWebhookContext(sign(body, SECRET), 'flat', SECRET, {}, body);
		const json = (await trigger.webhook.call(context)).workflowData?.[0][0].json;
		expect(json?.answers_flat).toEqual(answers_flat);
		for (const [i, key] of FLAT_ENVELOPE_KEYS.entries()) {
			expect(json?.[`${key} (2)`]).toBe(i);
		}
		expect(json).not.toHaveProperty('quiz_result');
	});

	it('keeps answers_flat independent of Include Unanswered Questions', async () => {
		const { context } = createWebhookContext(
			sign(RAW_BODY, SECRET),
			'flat',
			SECRET,
			{ includeUnanswered: true },
			RAW_BODY,
		);
		const json = (await trigger.webhook.call(context)).workflowData?.[0][0].json;
		expect(json?.answers_flat).toEqual(DELIVERY.response.answers_flat);
		expect(json?.['Comments?']).toBeNull();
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
