import { describe, expect, it } from 'vitest';

import { EmpirioAiApi } from '../credentials/EmpirioAiApi.credentials';
import { EmpirioAiOAuth2Api } from '../credentials/EmpirioAiOAuth2Api.credentials';
import { EmpirioAiOAuth2AutoApi } from '../credentials/EmpirioAiOAuth2AutoApi.credentials';
import { credentialTypeFor, REST_BASE_URL } from '../nodes/shared/constants';

function defaults(credential: { properties: Array<{ name: string; default: unknown }> }) {
	return Object.fromEntries(
		credential.properties.map((property) => [property.name, property.default]),
	);
}

describe('public credential endpoints', () => {
	it('uses only the production REST endpoint for API keys', () => {
		const credential = new EmpirioAiApi();
		expect(credential.test.request.headers).toMatchObject({ 'X-Empirio-Client': 'n8n' });

		expect(defaults(credential)).toMatchObject({ baseUrl: REST_BASE_URL });
		expect(credential.properties.some((property) => property.name === 'environment')).toBe(false);
	});

	it('uses the matching production endpoints for OAuth', () => {
		const credential = new EmpirioAiOAuth2Api();
		expect(credential.test.request.headers).toMatchObject({ 'X-Empirio-Client': 'n8n' });

		expect(defaults(credential)).toMatchObject({
			baseUrl: REST_BASE_URL,
			authUrl: 'https://www.empirio.ai/oauth/authorize',
			accessTokenUrl: 'https://platform.empirio.ai/mcp-oauth-token',
		});
		expect(credential.properties.some((property) => property.name === 'environment')).toBe(false);
	});
});

describe('automatic OAuth', () => {
	it('discovers REST and keeps saved own-client credentials separate', () => {
		const credential = new EmpirioAiOAuth2AutoApi();
		expect(defaults(credential)).toMatchObject({
			useDynamicClientRegistration: true,
			serverUrl: REST_BASE_URL,
			baseUrl: REST_BASE_URL,
		});
		expect(credentialTypeFor('oAuth2Auto')).toBe(credential.name);
		expect(credentialTypeFor('oAuth2')).toBe(new EmpirioAiOAuth2Api().name);
		expect(defaults(new EmpirioAiOAuth2Api())).not.toHaveProperty(
			'useDynamicClientRegistration',
			true,
		);
	});
});
