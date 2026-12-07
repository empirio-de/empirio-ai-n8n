import {
	NodeOperationError,
	type IDataObject,
	type INodeProperties,
	type INodePropertyOptions,
	type PreSendAction,
} from 'n8n-workflow';
import { readChoice } from '../shared/parameters';
import { setIdempotencyKey } from './GenericFunctions';

export const setSurveyModeIntoBody: PreSendAction = async function (requestOptions) {
	const mode = readChoice(
		this,
		'surveyMode',
		'Survey Mode',
		['survey', 'quiz', 'live'] as const,
		'survey',
	);
	const raw = this.getNodeParameter('version', '') as unknown;
	if (raw === '' || raw === undefined || raw === null) {
		throw new NodeOperationError(this.getNode(), 'Canonical Version is missing', {
			description: 'Map `version` from a Survey → Get that runs right before this step.',
		});
	}
	const version = typeof raw === 'number' ? raw : typeof raw === 'string' ? Number(raw) : NaN;
	if (!Number.isInteger(version) || version < 1 || version > 2147483647) {
		throw new NodeOperationError(
			this.getNode(),
			'Canonical Version must be a positive integer from Survey → Get',
		);
	}
	requestOptions.body = {
		...((requestOptions.body as IDataObject) ?? {}),
		survey_mode: mode,
		version,
	};
	return requestOptions;
};

export const surveyModeOperation: INodePropertyOptions = {
	name: 'Change Mode',
	value: 'changeMode',
	action: 'Change the effective survey mode',
	description:
		'Change mode immediately, deactivate participation and keep other draft edits pending',
	routing: {
		request: { method: 'POST', url: '=/surveys/{{$parameter.surveyId}}/mode' },
		send: { preSend: [setSurveyModeIntoBody, setIdempotencyKey] },
		output: { postReceive: [{ type: 'rootProperty', properties: { property: 'data' } }] },
	},
};
const displayOptions = { show: { resource: ['survey'], operation: ['changeMode'] } };
export const surveyModeFields: INodeProperties[] = [
	{
		displayName: 'Survey Mode',
		name: 'surveyMode',
		type: 'options',
		default: 'survey',
		required: true,
		options: [
			{ name: 'Survey', value: 'survey' },
			{ name: 'Quiz', value: 'quiz' },
			{ name: 'Live Poll', value: 'live' },
		],
		displayOptions,
	},
	{
		displayName: 'Canonical Version',
		name: 'version',
		type: 'number',
		default: '',
		required: true,
		typeOptions: { minValue: 1, numberPrecision: 0 },
		displayOptions,
		hint: 'Map {{ $json.version }} from a Survey → Get right before this step',
		description:
			'The top-level version returned by Survey → Get, not published.version. Stale versions are refused.',
	},
	{
		displayName:
			'Changing mode deactivates participation and ends any live session or rehearsal. Other draft changes stay pending. Activate separately when ready.',
		name: 'surveyModeNotice',
		type: 'notice',
		default: '',
		displayOptions,
	},
];
