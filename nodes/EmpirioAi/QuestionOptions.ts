import type { ILoadOptionsFunctions, INodePropertyOptions } from 'n8n-workflow';

import { empirioApiRequest, toSurveyId } from '../shared/transport';

interface QuestionCatalogItem {
	question_id: string | null;
	title: string | null;
	type: string | null;
}

/**
 * Fill question dropdowns for the currently selected survey.
 *
 * Backed by `GET /surveys/{survey_id}/responses/questions`, whose
 * `question_id` values are the same stable identifiers the analytics and
 * webhook payloads use, so a selected option is a valid join key everywhere.
 */
export async function getQuestions(this: ILoadOptionsFunctions): Promise<INodePropertyOptions[]> {
	const surveyId = toSurveyId(this, this.getCurrentNodeParameter('surveyId', { extractValue: true }));
	const response = await empirioApiRequest.call(
		this,
		'GET',
		`/surveys/${surveyId}/responses/questions`,
	);

	const questions = (response.questions ?? []) as QuestionCatalogItem[];

	return questions
		.filter((question): question is QuestionCatalogItem & { question_id: string } =>
			Boolean(question.question_id),
		)
		.map((question) => ({
			name: question.title ?? question.question_id,
			value: question.question_id,
			description: question.type ?? undefined,
		}));
}
