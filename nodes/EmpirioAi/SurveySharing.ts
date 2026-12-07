import {
	NodeOperationError,
	type IDataObject,
	type IExecuteSingleFunctions,
	type IHttpRequestOptions,
	type INodeProperties,
	type PreSendAction,
} from 'n8n-workflow';

import { readInstant } from '../shared/parameters';
import { answerFiltersField, readAnswerFilters } from './AnswerFilters';
import { readResponseFilters, responseFilterOptions } from './ResponseMetadata';

/** Access Control choices, sent as `share.access_mode`; "Keep Current" (`''`) sends nothing. */
const ACCESS_MODES = ['open', 'code', 'invite_only'];

/** The Result tab's switches, in the API's names. */
const RESULT_SWITCHES: Array<[string, string]> = [
	['summary', 'summary'],
	['charts', 'charts'],
	['responses', 'responses'],
	['omitPersonal', 'omit_personal'],
];

/** Where Survey → Update keeps the results link's Response Filter, in manual and AI mode. */
const RESULTS_FILTER_PATH = 'updateFields.share.links.results.filter';

function isObject(value: unknown): value is IDataObject {
	return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** Add to `share` on the body, beside what the other Share field put there. */
function mergeShare(request: IHttpRequestOptions, share: IDataObject): IHttpRequestOptions {
	if (Object.keys(share).length === 0) return request;
	const body = { ...((request.body as IDataObject) ?? {}) };
	body.share = { ...((body.share as IDataObject) ?? {}), ...share };
	request.body = body;
	return request;
}

/**
 * `share.links.results.filter` from the Response Filter's fields: the date
 * range, the answer filters, then the response filters the response reads
 * offer. The API replaces the stored filter with it as a whole, so it is sent
 * complete, and with no field added it is `{}`, which clears the filter.
 */
async function readResultsFilter(context: IExecuteSingleFunctions): Promise<IDataObject> {
	const collected = (context.getNodeParameter(RESULTS_FILTER_PATH, {}) ?? {}) as IDataObject;
	const filter: IDataObject = {};
	for (const [field, key, label] of [
		['dateFrom', 'date_from', 'Date From'],
		['dateTo', 'date_to', 'Date To'],
	] as const) {
		const value = readInstant(context, collected[field], label);
		if (value !== undefined) filter[key] = value;
	}
	const answers = await readAnswerFilters(context, 200, {
		path: `${RESULTS_FILTER_PATH}.answerFilters`,
		target: 'resultsLink',
	});
	if (answers !== undefined) filter.answer_filters = answers;
	return { ...filter, ...readResponseFilters(context, RESULTS_FILTER_PATH) };
}

/**
 * Share → Share Links as `share.links`. Each field the author added is sent;
 * the participant link is sent only to renew its code, and an added Results
 * Link creates the link even with no settings. An added Response Filter
 * replaces the stored filter; a Results Link without one keeps it.
 */
export const setShareLinksIntoBody: PreSendAction = async function (
	this: IExecuteSingleFunctions,
	request: IHttpRequestOptions,
) {
	const fail = (message: string): never => {
		throw new NodeOperationError(this.getNode(), message);
	};
	const card: unknown = this.getNodeParameter('updateFields.share.links', {});
	if (!isObject(card)) return fail('Share Links must be a collection');
	const links: IDataObject = {};
	if (Object.prototype.hasOwnProperty.call(card, 'participant')) {
		const participant = card.participant;
		if (!isObject(participant)) return fail('Participant Link must be a collection');
		const renew = participant.renewCode;
		if (renew !== undefined && typeof renew !== 'boolean')
			fail('Renew Access Code must be on or off');
		if (renew === true) links.participant = { renew_code: true };
	}
	if (Object.prototype.hasOwnProperty.call(card, 'presentation')) {
		if (typeof card.presentation !== 'boolean')
			fail('Create Presentation Link must be on or off');
		if (card.presentation) links.presentation = {};
	}
	if (Object.prototype.hasOwnProperty.call(card, 'results')) {
		const raw = card.results;
		if (!isObject(raw)) return fail('Results Link must be a collection');
		const results: IDataObject = {};
		for (const [name, apiKey] of RESULT_SWITCHES) {
			if (!Object.prototype.hasOwnProperty.call(raw, name)) continue;
			const value = raw[name];
			if (typeof value !== 'boolean') fail(`${name} must be on or off`);
			results[apiKey] = value;
		}
		if (Object.prototype.hasOwnProperty.call(raw, 'filter')) {
			if (!isObject(raw.filter)) return fail('Response Filter must be a collection of conditions');
			results.filter = await readResultsFilter(this);
		}
		links.results = results;
	}
	return mergeShare(request, Object.keys(links).length > 0 ? { links } : {});
};

/** Share → Access Control as `share.access_mode`; "Keep Current" sends nothing. */
export const setAccessModeIntoBody: PreSendAction = async function (
	this: IExecuteSingleFunctions,
	request: IHttpRequestOptions,
) {
	const accessMode = this.getNodeParameter('updateFields.share.accessMode', '');
	if (accessMode === '') return request;
	if (typeof accessMode !== 'string' || !ACCESS_MODES.includes(accessMode))
		throw new NodeOperationError(this.getNode(), 'Access Control must be Open, With Code or Invite-Only');
	return mergeShare(request, { access_mode: accessMode });
};

/**
 * The Result tab's filter: which responses the results link includes. The
 * node cannot see the survey's mode, so each mode-only condition names its
 * mode in its description, as on the response reads.
 */
const resultsFilterField: INodeProperties = {
	displayName: 'Response Filter',
	name: 'filter',
	type: 'collection',
	default: {},
	placeholder: 'Add Condition',
	description:
		'Which responses the link includes. Adding this replaces the stored filter as a whole with the conditions added to it, which combine; added without any, it clears the filter, so the link includes every response again. Leave it out to keep the stored filter.',
	options: [
		{
			displayName: 'Date From',
			name: 'dateFrom',
			type: 'dateTime',
			default: '',
			description: 'Only responses submitted at or after this moment',
		},
		{
			displayName: 'Date To',
			name: 'dateTo',
			type: 'dateTime',
			default: '',
			description: 'Only responses submitted at or before this moment',
		},
		answerFiltersField(
			undefined,
			'Only responses that answered particular questions in particular ways, or answered or skipped them. Filters combine. At most 200 rows.',
			'resultsLink',
		),
		...responseFilterOptions,
	],
};

/** The Share Links card's tabs that take settings: Participation, Presentation and Result. */
const linkFields: INodeProperties[] = [
	{
		displayName: 'Participant Link',
		name: 'participant',
		type: 'collection',
		default: {},
		placeholder: 'Add Setting',
		description: 'The participation link. Only added settings are sent.',
		options: [
			{
				displayName: 'Renew Access Code',
				name: 'renewCode',
				type: 'boolean',
				default: true,
				description:
					'Whether to replace the access code at once while the published access control is With Code. The old code stops working; the new one is returned in share.links.participant.access_code. Only the survey owner can renew it.',
			},
		],
	},
	{
		displayName: 'Create Presentation Link',
		name: 'presentation',
		type: 'boolean',
		default: false,
		description:
			'Whether to create or return the presentation link immediately, without publishing draft changes. Live polls only.',
	},
	{
		displayName: 'Results Link',
		name: 'results',
		type: 'collection',
		default: {},
		placeholder: 'Add Setting',
		description:
			'Create or configure the results link immediately. Adding this collection creates the link even with no settings. Leave it out to keep sharing unchanged.',
		options: [
			// The Result tab's checkboxes, with the web UI's names; Leave Out Personal Data has no
			// checkbox there.
			...[
				['summary', 'Summary', 'Whether the link shows the summary. Only added settings are sent.'],
				['charts', 'Charts', 'Whether the link shows the charts. Only added settings are sent.'],
				['responses', 'Responses', 'Whether the link shows the individual responses. Only added settings are sent.'],
				[
					'omitPersonal',
					'Leave Out Personal Data',
					'Whether the link leaves out the answers to personal questions. Only added settings are sent.',
				],
			].map(([name, displayName, description]): INodeProperties => ({
				name,
				displayName,
				type: 'boolean',
				default: false,
				description,
			})),
			resultsFilterField,
		],
	},
];

/**
 * Sharing settings inside Survey → Update → Share, in the Share tab's order: the
 * Share Links card (`share.links`) with its Participation, Presentation and
 * Result tabs, then Access (`share.access_mode`).
 */
export const surveySharingFields: INodeProperties[] = [
	{
		displayName: 'Share Links',
		name: 'links',
		type: 'collection',
		default: {},
		placeholder: 'Add Link',
		description:
			'The participant, presentation and results links, which apply immediately. Only added links are sent.',
		routing: { send: { preSend: [setShareLinksIntoBody] } },
		options: linkFields,
	},
	{
		displayName: 'Access Control',
		name: 'accessMode',
		type: 'options',
		default: '',
		options: [
			{
				name: 'Keep Current',
				value: '',
				description: 'Leave the access control as it is',
			},
			{
				name: 'Open',
				value: 'open',
				description: 'Anyone with the participation link takes part',
			},
			{
				name: 'With Code',
				value: 'code',
				description:
					"Anyone with the participation link and the survey's six-digit access code takes part. Publishing creates the code; Survey → Get returns it in share.links.participant.access_code.",
			},
			{
				name: 'Invite-Only',
				value: 'invite_only',
				description:
					'Only invited people take part, each with the personal code of an invitation (Invitation → Create)',
			},
		],
		description:
			'Access tab: who may take part. Unlike the share links, this changes the working draft and takes effect with the next publish, which also creates an access code if needed and retains it when protection is turned off. Surveys and quizzes only: a live poll uses its room code.',
		routing: { send: { preSend: [setAccessModeIntoBody] } },
	},
];
