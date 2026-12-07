import type { ILoadOptionsFunctions, INodeListSearchResult, INodeProperties } from 'n8n-workflow';

import { empirioApiRequest } from '../shared/transport';

interface SurveySummary {
	id: string;
	title: string;
	is_published: boolean;
}

/** Page size used when filling the survey dropdown. Matches the API maximum. */
const SURVEY_PAGE_SIZE = 100;

/**
 * Fill the survey dropdown of the `survey` resource locator.
 *
 * The API has no server-side title search, so every accessible survey is
 * fetched once and filtered locally against the text typed in the dropdown.
 */
export async function searchSurveys(
	this: ILoadOptionsFunctions,
	filter?: string,
): Promise<INodeListSearchResult> {
	const surveys: SurveySummary[] = [];
	let offset = 0;
	let total = 0;

	do {
		const page = await empirioApiRequest.call(this, 'GET', '/surveys', undefined, {
			limit: SURVEY_PAGE_SIZE,
			offset,
		});

		const pageSurveys = (page.surveys ?? []) as SurveySummary[];
		surveys.push(...pageSurveys);
		total = typeof page.total_count === 'number' ? page.total_count : surveys.length;
		offset += SURVEY_PAGE_SIZE;

		if (pageSurveys.length === 0) {
			break;
		}
	} while (surveys.length < total);

	const needle = filter?.toLowerCase() ?? '';
	const results = surveys
		.map((survey) => ({
			name: survey.is_published ? survey.title : `${survey.title} (draft)`,
			value: survey.id,
		}))
		.filter(
			(entry) =>
				needle.length === 0 ||
				entry.name.toLowerCase().includes(needle) ||
				entry.value.toLowerCase() === needle,
		)
		.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));

	return { results };
}

/**
 * Resource locator for a survey. Reused by every operation that addresses a
 * single survey, and by the trigger node.
 *
 * A dropdown loaded per survey depends on `surveyId.value`, never on bare
 * `surveyId`: the editor joins the dependency values into one string to see
 * whether to reload, and a locator value is an object that always joins to
 * `[object Object]`, so picking another survey left the previous survey's
 * questions in the list. n8n's own nodes address locators the same way.
 */
export const surveyLocator: INodeProperties = {
	displayName: 'Survey',
	name: 'surveyId',
	type: 'resourceLocator',
	default: { mode: 'list', value: '' },
	required: true,
	description: 'The survey to act on',
	modes: [
		{
			displayName: 'From List',
			name: 'list',
			type: 'list',
			placeholder: 'Select a survey...',
			typeOptions: {
				searchListMethod: 'searchSurveys',
				searchFilterRequired: false,
				searchable: true,
			},
		},
		{
			displayName: 'By URL',
			name: 'url',
			type: 'string',
			placeholder: 'e.g. https://www.empirio.ai/s/3f8d4b21-7a95-4c6e-89b1-2d5e7f1c9a34',
			hint: 'The public survey link, or the editor URL from your browser\u2019s address bar.',
			validation: [
				{
					type: 'regex',
					properties: {
						regex:
							'(?:.*\\/s\\/|.*[?&]id=)([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}).*',
						errorMessage: 'Not a valid empirio.ai survey URL',
					},
				},
			],
			extractValue: {
				type: 'regex',
				regex:
					'(?:.*\\/s\\/|.*[?&]id=)([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})',
			},
		},
		{
			displayName: 'By ID',
			name: 'id',
			type: 'string',
			placeholder: 'e.g. 3f8d4b21-7a95-4c6e-89b1-2d5e7f1c9a34',
			validation: [
				{
					type: 'regex',
					properties: {
						regex:
							'^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$',
						errorMessage: 'Not a valid survey ID',
					},
				},
			],
		},
	],
};
