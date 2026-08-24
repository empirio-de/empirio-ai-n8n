import { describe, expect, it } from 'vitest';

import { EmpirioAiTrigger } from '../nodes/EmpirioAiTrigger/EmpirioAiTrigger.node';
import { createMockContext, type RecordedRequest } from './helpers';

const SURVEY_ID = '3f8d4b21-7a95-4c6e-89b1-2d5e7f1c9a34';
const WEBHOOK_URL = 'https://n8n.example.com/webhook/abc/webhook';
const WEBHOOK_ID = 'wh_123';
const SECRET = 'f'.repeat(64);

const trigger = new EmpirioAiTrigger();
const hooks = trigger.webhookMethods.default;

const baseParameters = {
	authentication: 'apiKey',
	surveyId: { mode: 'list', value: SURVEY_ID },
	options: {},
};

function registration(endpointUrl: string) {
	return { id: WEBHOOK_ID, survey_id: SURVEY_ID, endpoint_url: endpointUrl, managed_by: 'n8n' };
}

describe('EmpirioTrigger checkExists', () => {
	// `checkExists` is a probe. A registration this node holds no secret for is
	// reported as missing so `create` can adopt it — rotating from the probe
	// would invalidate the secret of whoever registered the URL first, which is
	// reachable by exporting and re-importing a workflow (the webhook ID, and so
	// the callback URL, survives the round trip; the stored secret does not).
	it('reports a registration it holds no secret for as missing, without rotating', async () => {
		const { context, staticData, requests } = createMockContext({
			parameters: baseParameters,
			respond: () => ({ ok: true, data: { webhooks: [registration(WEBHOOK_URL)] } }),
		});

		await expect(hooks.checkExists.call(context)).resolves.toBe(false);

		expect(staticData.secret).toBeUndefined();
		expect(requests.map((request: RecordedRequest) => request.options.url)).toEqual([
			`https://platform.empirio.ai/rest/v1/surveys/${SURVEY_ID}/webhooks`,
		]);
	});

	it('keeps a secret that is already stored instead of rotating it', async () => {
		const { context, staticData, requests } = createMockContext({
			parameters: baseParameters,
			staticData: { secret: SECRET },
			respond: () => ({ ok: true, data: { webhooks: [registration(WEBHOOK_URL)] } }),
		});

		await expect(hooks.checkExists.call(context)).resolves.toBe(true);

		expect(staticData.webhookId).toBe(WEBHOOK_ID);
		expect(requests).toHaveLength(1);
	});

	it('reports no registration when another endpoint URL is registered', async () => {
		const { context, staticData, requests } = createMockContext({
			parameters: baseParameters,
			respond: () => ({
				ok: true,
				data: { webhooks: [registration('https://other.example.com/webhook/xyz')] },
			}),
		});

		await expect(hooks.checkExists.call(context)).resolves.toBe(false);

		expect(staticData.webhookId).toBeUndefined();
		expect(requests).toHaveLength(1);
	});

	it('accepts a payload that is not wrapped in the REST envelope', async () => {
		const { context, staticData } = createMockContext({
			parameters: baseParameters,
			staticData: { secret: SECRET },
			respond: () => ({ webhooks: [registration(WEBHOOK_URL)] }),
		});

		await expect(hooks.checkExists.call(context)).resolves.toBe(true);
		expect(staticData.webhookId).toBe(WEBHOOK_ID);
	});
});

describe('EmpirioTrigger create', () => {
	// The action node routes through `{{ $credentials.baseUrl }}`. This helper
	// used a constant instead, so a credential pointing anywhere but the default
	// host registered its webhook against production while the operations talked
	// to the host the credential named — visible only when the two differ.
	// The host is deliberately fictional: this package is mirrored to a public
	// repository, and scripts/audit-public-snapshot.mjs rejects any real internal
	// host. The test only needs a base URL that differs from the default.
	it('registers against the base URL the credential names', async () => {
		const { context, requests } = createMockContext({
			parameters: baseParameters,
			credentials: { baseUrl: 'https://platform.example.com/rest/v1' },
			respond: () => ({
				ok: true,
				data: { webhook: registration(WEBHOOK_URL), secret: SECRET, already_exists: false },
			}),
		});

		await expect(hooks.create.call(context)).resolves.toBe(true);

		expect(requests[0].options.url).toBe(
			`https://platform.example.com/rest/v1/surveys/${SURVEY_ID}/webhooks`,
		);
	});

	it('registers the node webhook URL and stores the returned secret', async () => {
		const { context, staticData, requests } = createMockContext({
			parameters: baseParameters,
			workflowName: 'Ship responses to the CRM',
			respond: () => ({
				ok: true,
				data: {
					webhook: registration(WEBHOOK_URL),
					secret: SECRET,
					already_exists: false,
				},
			}),
		});

		await expect(hooks.create.call(context)).resolves.toBe(true);

		expect(staticData.webhookId).toBe(WEBHOOK_ID);
		expect(staticData.secret).toBe(SECRET);
		expect(requests).toHaveLength(1);
		expect(requests[0].options.method).toBe('POST');
		expect(requests[0].options.body).toEqual({
			endpoint_url: WEBHOOK_URL,
			label: 'Ship responses to the CRM',
			managed_by: 'n8n',
		});
	});

	it('uses the label from the node options when one is set', async () => {
		const { context, requests } = createMockContext({
			parameters: { ...baseParameters, options: { label: '  Weekly digest  ' } },
			respond: () => ({ ok: true, data: { webhook: registration(WEBHOOK_URL), secret: SECRET } }),
		});

		await hooks.create.call(context);

		expect((requests[0].options.body as { label: string }).label).toBe('Weekly digest');
	});

	it('rotates the secret when the endpoint was already registered', async () => {
		const { context, staticData, requests } = createMockContext({
			parameters: baseParameters,
			respond: (request) =>
				request.options.url?.endsWith('/rotate-secret')
					? { ok: true, data: { webhook: registration(WEBHOOK_URL), secret: SECRET } }
					: {
							ok: true,
							data: {
								webhook: registration(WEBHOOK_URL),
								secret: null,
								already_exists: true,
							},
						},
		});

		await expect(hooks.create.call(context)).resolves.toBe(true);

		expect(staticData.webhookId).toBe(WEBHOOK_ID);
		expect(staticData.secret).toBe(SECRET);
		expect(requests).toHaveLength(2);
		expect(requests[1].options.url).toBe(
			`https://platform.empirio.ai/rest/v1/webhooks/${WEBHOOK_ID}/rotate-secret`,
		);
	});

	it('sends an idempotency key with every write', async () => {
		const { context, requests } = createMockContext({
			parameters: baseParameters,
			respond: () => ({ ok: true, data: { webhook: registration(WEBHOOK_URL), secret: SECRET } }),
		});

		await hooks.create.call(context);

		const key = (requests[0].options.headers as Record<string, string>)['Idempotency-Key'];
		expect(key).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
		expect(key.length).toBeLessThanOrEqual(128);
	});

	it('fails when empirio answers without a webhook ID', async () => {
		const { context } = createMockContext({
			parameters: baseParameters,
			respond: () => ({ ok: true, data: {} }),
		});

		await expect(hooks.create.call(context)).rejects.toThrow(/webhook ID/i);
	});
});

describe('EmpirioTrigger delete', () => {
	it('deletes the registration and clears the stored state', async () => {
		const { context, staticData, requests } = createMockContext({
			parameters: baseParameters,
			staticData: { webhookId: WEBHOOK_ID, secret: SECRET },
			respond: () => ({ ok: true, data: { deleted: true } }),
		});

		await expect(hooks.delete.call(context)).resolves.toBe(true);

		expect(requests).toHaveLength(1);
		expect(requests[0].options.method).toBe('DELETE');
		expect(requests[0].options.url).toBe(
			`https://platform.empirio.ai/rest/v1/webhooks/${WEBHOOK_ID}`,
		);
		expect(staticData.webhookId).toBeUndefined();
		expect(staticData.secret).toBeUndefined();
	});

	it('does nothing when no registration was ever stored', async () => {
		const { context, requests } = createMockContext({ parameters: baseParameters });

		await expect(hooks.delete.call(context)).resolves.toBe(true);
		expect(requests).toHaveLength(0);
	});

	it('surfaces a failed deletion instead of swallowing it', async () => {
		const { context } = createMockContext({
			parameters: baseParameters,
			staticData: { webhookId: WEBHOOK_ID, secret: SECRET },
			respond: () => {
				throw new Error('404 - webhook not found');
			},
		});

		await expect(hooks.delete.call(context)).rejects.toThrow(/webhook not found/);
	});
});

describe('EmpirioTrigger credential selection', () => {
	it('authenticates with the OAuth2 credential when OAuth2 is selected', async () => {
		const { context, requests } = createMockContext({
			parameters: { ...baseParameters, authentication: 'oAuth2' },
			respond: () => ({ ok: true, data: { webhooks: [] } }),
		});

		await hooks.checkExists.call(context);

		expect(requests[0].credentialType).toBe('empirioAiOAuth2Api');
	});

	it('authenticates with the API key credential otherwise', async () => {
		const { context, requests } = createMockContext({
			parameters: baseParameters,
			respond: () => ({ ok: true, data: { webhooks: [] } }),
		});

		await hooks.checkExists.call(context);

		expect(requests[0].credentialType).toBe('empirioAiApi');
	});
});
