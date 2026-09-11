import type { INodeProperties } from 'n8n-workflow';
import { EmpirioAiOAuth2Api } from './EmpirioAiOAuth2Api.credentials';

/** Public PKCE client registered by n8n, with no client secret to copy. */
export class EmpirioAiOAuth2AutoApi extends EmpirioAiOAuth2Api {
	name = 'empirioAiOAuth2AutoApi';
	displayName = 'empirio.ai OAuth2';
	properties: INodeProperties[] = [
		{
			displayName: 'Connect to authorize surveys, responses, and webhooks together.',
			name: 'setupNotice',
			type: 'notice',
			default: '',
		},
		{
			displayName: 'Use Dynamic Client Registration',
			name: 'useDynamicClientRegistration',
			type: 'hidden',
			default: true,
		},
		{
			displayName: 'Server URL',
			name: 'serverUrl',
			type: 'hidden',
			default: 'https://platform.empirio.ai/rest/v1',
			required: true,
		},
		{
			displayName: 'Base URL',
			name: 'baseUrl',
			type: 'hidden',
			default: 'https://platform.empirio.ai/rest/v1',
		},
	];
}
