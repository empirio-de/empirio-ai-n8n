import type {
	IAuthenticateGeneric,
	Icon,
	ICredentialTestRequest,
	ICredentialType,
	INodeProperties,
} from 'n8n-workflow';

export class EmpirioAiApi implements ICredentialType {
	name = 'empirioAiApi';

	displayName = 'empirio.ai API';

	icon: Icon = { light: 'file:../icons/empirio.svg', dark: 'file:../icons/empirio.dark.svg' };

	documentationUrl = 'https://www.empirio.ai/help/integrations';

	properties: INodeProperties[] = [
		{
			displayName: 'API Key',
			name: 'apiKey',
			type: 'string',
			typeOptions: { password: true },
			default: '',
			required: true,
			placeholder: 'e.g. sk_live_…',
			description:
				'REST API key created under Integrations in the empirio.ai dashboard. The key is shown once, when it is created.',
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
	];

	authenticate: IAuthenticateGeneric = {
		type: 'generic',
		properties: {
			headers: {
				Authorization: '=Bearer {{$credentials?.apiKey}}',
			},
		},
	};

	test: ICredentialTestRequest = {
		request: {
			baseURL: '={{$credentials?.baseUrl}}',
			url: '/me',
			method: 'GET',
			headers: { 'X-Empirio-Client': 'n8n' },
		},
	};
}
