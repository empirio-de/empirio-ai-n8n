import type { IDataObject, ILoadOptionsFunctions, INodePropertyOptions } from 'n8n-workflow';

import { empirioApiRequest, toSurveyId } from '../shared/transport';

/**
 * Dropdown loaders for the survey-mode features: live sessions, folders and
 * the people who can receive notifications.
 *
 * Every loader reads the same endpoint the matching operation calls, or the
 * survey read that lists what the operation accepts, so a dropdown can never
 * offer something the operation would not accept.
 */

/** The value the session filters send for "outside any live session". */
export const OUTSIDE_SESSION_VALUE = 'null';

interface LiveSessionSummary {
	id?: string;
	name?: string | null;
	/** `active`, `paused` or `ended`. */
	status?: string;
	started_at?: string;
}

function selectedSurveyId(context: ILoadOptionsFunctions): string {
	return toSurveyId(context, context.getCurrentNodeParameter('surveyId', { extractValue: true }));
}

/** The selected survey's newest live sessions, as Survey → Get lists them under `live_sessions`. */
async function loadLiveSessions(this: ILoadOptionsFunctions): Promise<LiveSessionSummary[]> {
	const survey = await empirioApiRequest.call(this, 'GET', `/surveys/${selectedSurveyId(this)}`);
	const listed = (survey.live_sessions as IDataObject | undefined)?.sessions;
	return (Array.isArray(listed) ? listed : []).filter(hasSessionId);
}

function hasSessionId(session: unknown): session is LiveSessionSummary {
	if (typeof session !== 'object' || session === null) return false;
	const { id } = session as LiveSessionSummary;
	return typeof id === 'string' && id.length > 0;
}

/** The three states a session reads as; anything else reads as ended. */
function sessionState(session: LiveSessionSummary): 'active' | 'paused' | 'ended' {
	return session.status === 'active' || session.status === 'paused' ? session.status : 'ended';
}

/** "Monday class (active)", "(paused)" or "(ended)" or, for a session without a name, its start time. */
function sessionOption(session: LiveSessionSummary): INodePropertyOptions {
	const label = session.name?.trim() || session.started_at || session.id!;
	return {
		name: `${label} (${sessionState(session)})`,
		value: session.id!,
		description: session.started_at ? `Started ${session.started_at}` : undefined,
	};
}

/**
 * The sessions as response filters, with one more choice in front: responses
 * given outside any live session, which the API selects with `null`.
 *
 * Rehearsals are left out. Their answers are stored apart from the results and
 * never reach a response read, export or results link, so filtering by one
 * always answers nothing — the same rule as the Make and Zapier filter lists.
 */
export async function getLiveSessionFilters(
	this: ILoadOptionsFunctions,
): Promise<INodePropertyOptions[]> {
	return [
		{
			name: 'Outside Any Live Session',
			value: OUTSIDE_SESSION_VALUE,
			description: 'Responses given through the normal survey link, not in a live session',
		},
		...(await loadLiveSessions.call(this)).map(sessionOption),
	];
}

interface FolderSummary {
	id?: string;
	name?: string;
	survey_count?: number;
}

async function loadFolders(this: ILoadOptionsFunctions): Promise<FolderSummary[]> {
	const response = await empirioApiRequest.call(this, 'GET', '/folders');
	return ((response.folders ?? []) as FolderSummary[]).filter(
		(folder) => typeof folder.id === 'string' && folder.id.length > 0,
	);
}

const folderOption = (folder: FolderSummary): INodePropertyOptions => ({
	name: folder.name || folder.id!,
	value: folder.id!,
	description:
		typeof folder.survey_count === 'number' ? `${folder.survey_count} surveys` : undefined,
});

/** Your folders, in your list order. */
export async function getFolders(this: ILoadOptionsFunctions): Promise<INodePropertyOptions[]> {
	return (await loadFolders.call(this)).map(folderOption);
}

/** Your folders for the survey list filter, with "Unfiled" first, which the API selects with `null`. */
export async function getFolderFilters(
	this: ILoadOptionsFunctions,
): Promise<INodePropertyOptions[]> {
	return [
		{ name: 'Unfiled Surveys', value: 'null', description: 'Surveys that are in no folder' },
		...(await loadFolders.call(this)).map(folderOption),
	];
}

interface Collaborator {
	user_id?: string;
	email?: string | null;
	display_name?: string | null;
	role?: string;
}

/**
 * Who can receive notifications: "Me" plus the owner and collaborators the
 * survey lists. The API accepts `me` for the account that runs the workflow.
 */
export async function getCollaborators(
	this: ILoadOptionsFunctions,
): Promise<INodePropertyOptions[]> {
	const surveyId = selectedSurveyId(this);
	const survey = await empirioApiRequest.call(this, 'GET', `/surveys/${surveyId}`);
	const people = ((survey.collaborators ?? []) as Collaborator[]).filter(
		(person) => typeof person.user_id === 'string' && person.user_id.length > 0,
	);

	return [
		{ name: 'Me', value: 'me', description: 'The account this workflow runs as' },
		...people.map((person) => ({
			name: `${person.display_name || person.email || person.user_id} (${person.role ?? 'collaborator'})`,
			value: person.user_id!,
			description: person.email ?? undefined,
		})),
	];
}
