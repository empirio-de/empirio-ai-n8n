import type { Icon, ICredentialTestRequest, ICredentialType, INodeProperties } from 'n8n-workflow';

/**
 * OAuth 2.1 credential for empirio.
 *
 * empirio supports confidential clients, so every n8n instance registers its
 * own client (with its own `https://<instance-host>/rest/oauth2-credential/callback`
 * redirect URL) under Integrations in the empirio dashboard. The authorization
 * code flow is protected with PKCE S256 and the client secret is sent in the
 * token request body (`client_secret_post`).
 */
export class EmpirioAiOAuth2Api implements ICredentialType {
	name = 'empirioAiOAuth2Api';

	extends = ['oAuth2Api'];

	displayName = 'empirio.ai OAuth2 API';

	icon: Icon = { light: 'file:../icons/empirio.svg', dark: 'file:../icons/empirio.dark.svg' };

	documentationUrl = 'https://www.empirio.ai/help/integrations';

	properties: INodeProperties[] = [
		{
			displayName:
				'Create an OAuth client under Integrations in the empirio.ai dashboard and register this exact redirect URL with it: the "OAuth Redirect URL" shown below.',
			name: 'setupNotice',
			type: 'notice',
			default: '',
		},
		{
			// Hidden and constant: the node's requestDefaults and the credential
			// test below both read it, so the host lives in one place per
			// credential rather than three.
			displayName: 'Base URL',
			name: 'baseUrl',
			type: 'hidden',
			default: 'https://platform.empirio.ai/rest/v1',
		},
		{
			displayName: 'Grant Type',
			name: 'grantType',
			type: 'hidden',
			default: 'pkce',
		},
		{
			displayName: 'Authorization URL',
			name: 'authUrl',
			type: 'hidden',
			default: 'https://www.empirio.ai/oauth/authorize',
			required: true,
		},
		{
			displayName: 'Access Token URL',
			name: 'accessTokenUrl',
			type: 'hidden',
			default: 'https://platform.empirio.ai/mcp-oauth-token',
			required: true,
		},
		{
			displayName: 'Scope',
			name: 'scope',
			type: 'hidden',
			// `webhooks` is its own grant: the trigger node registers a delivery
			// endpoint on the survey when a workflow is activated and removes it
			// on deactivation. It used to ride on `surveys`; a credential without
			// it now authenticates and then fails at trigger registration.
			default: 'surveys responses webhooks',
		},
		{
			displayName: 'Auth URI Query Parameters',
			name: 'authQueryParameters',
			type: 'hidden',
			default: '',
		},
		{
			displayName: 'Authentication',
			name: 'authentication',
			type: 'hidden',
			default: 'body',
		},
	];

	test: ICredentialTestRequest = {
		request: {
			baseURL: '={{$credentials?.baseUrl}}',
			url: '/me',
			method: 'GET',
			headers: { 'X-Empirio-Client': 'n8n' },
		},
	};
}
