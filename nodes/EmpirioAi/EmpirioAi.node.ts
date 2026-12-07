import { NodeConnectionTypes, type INodeType, type INodeTypeDescription } from 'n8n-workflow';

import { withApiErrorPresentation } from './ApiErrors';

import { BASE_URL_EXPRESSION, CREDENTIAL_TYPES, NODE_DESCRIPTION } from '../shared/constants';
import { folderFields, folderOperations } from './FolderDescription';
import { createInvitations } from './InvitationCreate';
import { invitationFields, invitationOperations } from './InvitationDescription';
import { getInvitations } from './Invitations';
import {
	getCollaborators,
	getFolderFilters,
	getFolders,
	getLiveSessionFilters,
} from './ModeOptions';
import {
	getDraftQuestions,
	getEmailQuestions,
	getFileQuestions,
	getLogicRules,
	getOptionQuestions,
	getBuilderQuestionOptions,
	getRankingOptions,
	getBuilderRuleOptions,
	getQuestions,
	getResultsLinkFilterQuestions,
	getSurveyLocales,
} from './QuestionOptions';
import { responseFields, responseOperations } from './ResponseDescription';
import { searchSurveys } from './SurveyLocator';
import { surveyFields, surveyOperations } from './SurveyDescription';
import { getTimeZones } from './TimeZoneOptions';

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
		// Every operation raises a refused request with the API's own message as
		// its headline; see `withApiErrorPresentation` in ApiErrors.ts.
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
				// through Survey → Update, whose builder reuses their forms. Invitations
				// and folders are resources of their own: their operations act on those
				// objects, not on a survey's content.
				displayName: 'Resource',
				name: 'resource',
				type: 'options',
				noDataExpression: true,
				default: 'survey',
				options: [
					{ name: 'Folder', value: 'folder' },
					{ name: 'Invitation', value: 'invitation' },
					{ name: 'Response', value: 'response' },
					{ name: 'Survey', value: 'survey' },
				],
			},

			...withApiErrorPresentation(surveyOperations),
			...surveyFields,

			...withApiErrorPresentation(responseOperations),
			...responseFields,

			...withApiErrorPresentation(invitationOperations),
			...invitationFields,

			...withApiErrorPresentation(folderOperations),
			...folderFields,
		],
	};

	// Invitation → Create sends Input Items as one request rather than one per
	// item; see InvitationCreate.ts. An AI tool call runs its routing instead.
	customOperations = {
		invitation: { create: createInvitations },
	};

	methods = {
		listSearch: {
			searchSurveys,
		},
		loadOptions: {
			getQuestions,
			getResultsLinkFilterQuestions,
			getDraftQuestions,
			getOptionQuestions,
			getBuilderQuestionOptions,
			getRankingOptions,
			getBuilderRuleOptions,
			getLogicRules,
			getSurveyLocales,
			getEmailQuestions,
			getFileQuestions,
			getLiveSessionFilters,
			getInvitations,
			getFolders,
			getFolderFilters,
			getCollaborators,
			getTimeZones,
		},
	};
}
