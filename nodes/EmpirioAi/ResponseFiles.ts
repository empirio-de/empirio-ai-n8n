import {
	NodeOperationError,
	type IDataObject,
	type IExecuteSingleFunctions,
	type IHttpRequestOptions,
	type INodeExecutionData,
	type INodeProperties,
} from 'n8n-workflow';

import { describeValue } from '../shared/parameters';
import { RESPONSE_ID_PATTERN } from './ResponseDelete';

/**
 * `response:exportFiles` — the files participants uploaded to File Upload
 * questions: one file as binary data, or every file of the survey as ZIP
 * download links.
 *
 * The platform answers `GET /surveys/{survey_id}/responses/export/files`. For
 * one file it returns a named, signed link valid for an hour; the node fetches
 * the file from it right away and puts it on the item, so the next node can
 * store or forward it. For all files it packs a ZIP, waits for it and returns
 * one link per part (`parts`); those stay links, since a part can hold well
 * over a hundred megabytes. Running it again continues with a ZIP still being
 * packed. The links are signed, so fetching one carries no credential.
 */

/** `file_…` plus 22 base64url characters; mirrors `PUBLIC_FILE_ID_PATTERN` in `server/platform/_core/contracts/response-files.ts`. */
const FILE_ID_PATTERN = /^file_[A-Za-z0-9_-]{22}$/;

const show = (files?: 'file' | 'zip') => ({
	show: {
		resource: ['response'],
		operation: ['exportFiles'],
		...(files ? { filesToExport: [files] } : {}),
	},
});

export const responseFileFields: INodeProperties[] = [
	{
		displayName: 'Files',
		name: 'filesToExport',
		type: 'options',
		noDataExpression: true,
		default: 'file',
		displayOptions: show(),
		options: [
			{
				name: 'One File',
				value: 'file',
				description: 'One uploaded file, as binary data',
			},
			{
				name: 'All Files as ZIP',
				value: 'zip',
				description: 'Download links to a ZIP of every uploaded file of the survey',
			},
		],
	},
	{
		displayName: 'Response ID',
		name: 'responseId',
		type: 'string',
		default: '',
		required: true,
		placeholder: 'e.g. resp_wjTx0wZNwvjATA2vqQHpuA',
		displayOptions: show('file'),
		description:
			'The `response_id` of the participation the file belongs to. The trigger emits it on every delivery, and so does every row of Get Many.',
	},
	{
		displayName: 'File ID',
		name: 'fileId',
		type: 'string',
		default: '',
		required: true,
		placeholder: 'e.g. file_Q2xhcmlmeWluZ0lkMDAwMA',
		displayOptions: show('file'),
		description:
			'The `file_id` of the file. A File Upload answer is a list of files, each with its `file_id`, `name`, `size_bytes` and `content_type`.',
	},
	{
		displayName: 'Put Output File in Field',
		name: 'binaryPropertyName',
		type: 'string',
		default: 'data',
		required: true,
		displayOptions: show('file'),
		hint: 'The name of the output binary field to put the file in',
	},
	{
		displayName: 'Question Name or ID',
		name: 'questionId',
		type: 'options',
		typeOptions: { loadOptionsDependsOn: ['surveyId.value'], loadOptionsMethod: 'getFileQuestions' },
		default: '',
		displayOptions: show('zip'),
		description:
			'Optional. Pack only the files of this File Upload question. Choose from the list, or specify an ID using an <a href="https://docs.n8n.io/code/expressions/">expression</a>.',
	},
];

function readPublicId(
	this: IExecuteSingleFunctions,
	name: string,
	label: string,
	pattern: RegExp,
	example: string,
): string {
	// Not trimmed: a stray space is refused here rather than sent.
	const raw = this.getNodeParameter(name, '') as unknown;
	const value = typeof raw === 'string' ? raw : '';
	if (!pattern.test(value)) {
		throw new NodeOperationError(this.getNode(), `Invalid ${label}`, {
			message: `"${label}" has to be an ID as empirio.ai reports it, not ${describeValue(raw)}`,
			description: `It looks like ${example}. Map it from Get Many or the trigger.`,
		});
	}
	return value;
}

/** One file by its public IDs, or the ZIP with an optional question. */
export async function setExportFilesQuery(
	this: IExecuteSingleFunctions,
	requestOptions: IHttpRequestOptions,
): Promise<IHttpRequestOptions> {
	const qs: IDataObject = { ...((requestOptions.qs as IDataObject | undefined) ?? {}) };
	if (this.getNodeParameter('filesToExport', 'file') === 'zip') {
		const questionId = String(this.getNodeParameter('questionId', '') ?? '').trim();
		if (questionId) qs.question_id = questionId;
	} else {
		qs.response_id = readPublicId.call(
			this,
			'responseId',
			'Response ID',
			RESPONSE_ID_PATTERN,
			'`resp_wjTx0wZNwvjATA2vqQHpuA` or `part_jSh1yYC83FWbZ5by4cz4bg` (the `response_id`)',
		);
		qs.file_id = readPublicId.call(
			this,
			'fileId',
			'File ID',
			FILE_ID_PATTERN,
			'`file_Q2xhcmlmeWluZ0lkMDAwMA` (the `file_id` of an entry in a File Upload answer)',
		);
	}
	return { ...requestOptions, qs };
}

/** Fetch the one file behind its link and attach it as binary data; a ZIP's part links pass through. */
export async function attachDownloadedFile(
	this: IExecuteSingleFunctions,
	items: INodeExecutionData[],
): Promise<INodeExecutionData[]> {
	if (this.getNodeParameter('filesToExport', 'file') === 'zip') return items;
	const field = String(this.getNodeParameter('binaryPropertyName', 'data') ?? '').trim();
	if (field.length === 0) {
		throw new NodeOperationError(this.getNode(), '"Put Output File in Field" is empty');
	}
	return Promise.all(
		items.map(async (item) => {
			const file = item.json as IDataObject;
			if (typeof file.download_url !== 'string' || file.download_url.length === 0) {
				throw new NodeOperationError(this.getNode(), 'empirio.ai returned no download link for this file');
			}
			const body = (await this.helpers.httpRequest({
				method: 'GET',
				url: file.download_url,
				encoding: 'arraybuffer',
				json: false,
			})) as Parameters<IExecuteSingleFunctions['helpers']['prepareBinaryData']>[0];
			const binary = await this.helpers.prepareBinaryData(
				body,
				typeof file.name === 'string' ? file.name : undefined,
				typeof file.content_type === 'string' ? file.content_type : undefined,
			);
			return { ...item, json: file, binary: { ...(item.binary ?? {}), [field]: binary } };
		}),
	);
}
