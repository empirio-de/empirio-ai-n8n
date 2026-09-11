import { NodeConnectionTypes, type INodeType, type INodeTypeDescription } from 'n8n-workflow';

import { BASE_URL_EXPRESSION, CREDENTIAL_TYPES, NODE_DESCRIPTION } from '../shared/constants';
import {
	getDraftQuestions,
	getLogicRules,
	getOptionQuestions,
	getBuilderQuestionOptions,
	getBuilderRuleOptions,
	getQuestions,
	getSurveyLocales,
} from './QuestionOptions';
import { responseFields, responseOperations } from './ResponseDescription';
import { searchSurveys } from './SurveyLocator';
import { surveyFields, surveyOperations } from './SurveyDescription';

export class EmpirioAi implements INodeType {
	description: INodeTypeDescription = {
		displayName: 'empirio.ai',
		name: 'empirioAi',
		icon: { light: 'file:../../icons/empirio.svg', dark: 'file:../../icons/empirio.dark.svg' },
		group: ['input'],
		version: 1,
		subtitle: '={{$parameter["operation"] + ": " + $parameter["resource"]}}',
		description: NODE_DESCRIPTION,
		defaults: {
			name: 'empirio.ai',
		},
		usableAsTool: true,
		inputs: [NodeConnectionTypes.Main],
		outputs: [NodeConnectionTypes.Main],
		credentials: [
			{
				name: CREDENTIAL_TYPES.oauth2Auto,
				required: true,
				displayOptions: { show: { authentication: ['oAuth2Auto'] } },
			},
			{
				name: CREDENTIAL_TYPES.apiKey,
				required: true,
				displayOptions: { show: { authentication: ['apiKey'] } },
			},
			{
				name: CREDENTIAL_TYPES.oauth2,
				required: true,
				displayOptions: { show: { authentication: ['oAuth2'] } },
			},
		],
		requestDefaults: {
			baseURL: BASE_URL_EXPRESSION,
			headers: {
				Accept: 'application/json',
				'X-Empirio-Client': 'n8n',
				'Content-Type': 'application/json',
			},
			// Without this, axios serialises array query parameters as
			// `question_ids[]=a&question_ids[]=b`. The REST API validates query
			// parameters against a strict schema, so the bracketed key is rejected
			// outright — every request carrying a multi-select filter would 400.
			// `repeat` produces `question_ids=a&question_ids=b`, which the API
			// coerces back into an array.
			arrayFormat: 'repeat',
		},
		properties: [
			{
				displayName: 'Authentication',
				name: 'authentication',
				type: 'options',
				options: [
					{ name: 'OAuth2 (Automatic)', value: 'oAuth2Auto' },
					{
						name: 'API Key',
						value: 'apiKey',
					},
					{
						name: 'OAuth2 (Own Client)',
						value: 'oAuth2',
					},
				],
				default: 'apiKey',
			},
			{
				// Questions, answer options, logic rules and translations are edited
				// through Survey → Update, whose builder reuses their forms.
				displayName: 'Resource',
				name: 'resource',
				type: 'options',
				noDataExpression: true,
				default: 'survey',
				options: [
					{ name: 'Response', value: 'response' },
					{ name: 'Survey', value: 'survey' },
				],
			},

			...surveyOperations,
			...surveyFields,

			...responseOperations,
			...responseFields,
		],
	};

	methods = {
		listSearch: {
			searchSurveys,
		},
		loadOptions: {
			getQuestions,
			getDraftQuestions,
			getOptionQuestions,
			getBuilderQuestionOptions,
			getBuilderRuleOptions,
			getLogicRules,
			getSurveyLocales,
		},
	};
}
