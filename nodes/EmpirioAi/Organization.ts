// Folders: the Move to Folder destination and the folder update check.
import {
	NodeOperationError,
	type IDataObject,
	type IExecuteSingleFunctions,
	type IHttpRequestOptions,
	type PreSendAction,
} from 'n8n-workflow';

import { describeValue, readChoice, readToggle } from '../shared/parameters';

/**
 * Survey → Move to Folder, as exactly one of `folder_id`, `folder_name` or
 * `folder_id: null`.
 *
 * Refused before the request when the chosen destination has no value: an
 * empty folder would otherwise read as "Top Level" on the API side, which
 * takes `null` as "out of every folder", and file the survey somewhere the
 * author never chose.
 */
export const setMoveDestinationIntoBody: PreSendAction = async function (
	this: IExecuteSingleFunctions,
	requestOptions: IHttpRequestOptions,
): Promise<IHttpRequestOptions> {
	const destination = readChoice(
		this,
		'moveDestination',
		'Destination',
		['folder', 'name', 'top'] as const,
		'folder',
	);
	const body: IDataObject = { ...((requestOptions.body as IDataObject) ?? {}) };

	if (destination === 'top') {
		body.folder_id = null;
	} else if (destination === 'folder') {
		const raw = this.getNodeParameter('folderId', '');
		const folderId = typeof raw === 'string' ? raw.trim() : '';
		if (!folderId) {
			throw new NodeOperationError(this.getNode(), 'No folder chosen', {
				message: 'Choose the folder to move the survey to',
				description: `"Folder" is empty${raw === '' ? '' : `, or its expression produced ${describeValue(raw)}`}. Choose "Top Level" as Destination to take the survey out of every folder.`,
			});
		}
		body.folder_id = folderId;
	} else {
		const raw = this.getNodeParameter('folderName', '');
		const name = typeof raw === 'string' ? raw.trim() : '';
		if (!name) {
			throw new NodeOperationError(this.getNode(), 'No folder name', {
				message: 'Enter the name of the folder to move the survey to',
				description: 'Choose "Top Level" as Destination to take the survey out of every folder.',
			});
		}
		if (name.length > 80) {
			throw new NodeOperationError(this.getNode(), 'Folder name too long', {
				message: `A folder name has at most 80 characters, this one has ${name.length}`,
			});
		}
		body.folder_name = name;
		if (readToggle(this, 'createIfMissing', 'Create If Missing')) body.create_if_missing = true;
	}

	requestOptions.body = body;
	return requestOptions;
};

/** Folder → Update needs something to change. */
export const requireFolderChange: PreSendAction = async function (
	this: IExecuteSingleFunctions,
	requestOptions: IHttpRequestOptions,
): Promise<IHttpRequestOptions> {
	const fields = (this.getNodeParameter('folderUpdateFields', {}) ?? {}) as IDataObject;
	const name = String(fields.name ?? '').trim();
	if (name.length === 0 && fields.position === undefined) {
		throw new NodeOperationError(this.getNode(), 'Nothing to change', {
			message: 'Add a new name or a new position under Update Fields',
		});
	}
	return requestOptions;
};
