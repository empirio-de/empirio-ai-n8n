import { describe, expect, it } from 'vitest';

import { EmpirioAiApi } from '../credentials/EmpirioAiApi.credentials';
import { EmpirioAiOAuth2Api } from '../credentials/EmpirioAiOAuth2Api.credentials';
import { REST_BASE_URL } from '../nodes/shared/constants';

function defaults(credential: { properties: Array<{ name: string; default: unknown }> }) {
	return Object.fromEntries(credential.properties.map((property) => [property.name, property.default]));
}

describe('public credential endpoints', () => {
	it('uses only the production REST endpoint for API keys', () => {
		const credential = new EmpirioAiApi();

		expect(defaults(credential)).toMatchObject({ baseUrl: REST_BASE_URL });
		expect(credential.properties.some((property) => property.name === 'environment')).toBe(false);
	});

	it('uses the matching production endpoints for OAuth', () => {
		const credential = new EmpirioAiOAuth2Api();

		expect(defaults(credential)).toMatchObject({
			baseUrl: REST_BASE_URL,
			authUrl: 'https://www.empirio.ai/oauth/authorize',
			accessTokenUrl: 'https://platform.empirio.ai/mcp-oauth-token',
		});
		expect(credential.properties.some((property) => property.name === 'environment')).toBe(false);
	});
});
