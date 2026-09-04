import type { ILoadOptionsFunctions, INodePropertyOptions } from 'n8n-workflow';

import { empirioApiRequest, toSurveyId } from '../shared/transport';

interface PublishedQuestion {
	question_id: string | null;
	question: string;
	type: string | null;
}

/**
 * Question types that never carry an answer, so no analytics operation can say
 * anything about them.
 *
 * `content` is a display block — a heading, a paragraph, an image between two
 * questions. The catalogue endpoint lists it because it is part of the survey,
 * but aggregating or cross-tabulating it returns an empty bucket list, and it
 * sits first in most surveys, which puts it at the top of the dropdown.
 */
const UNANSWERABLE_QUESTION_TYPES = new Set(['content']);

/**
 * Fill question dropdowns for the currently selected survey.
 *
 * Backed by the complete published definition in `survey_get`. Draft-only
 * questions are deliberately excluded because no response can name them.
 */
export async function getQuestions(this: ILoadOptionsFunctions): Promise<INodePropertyOptions[]> {
	const surveyId = toSurveyId(
		this,
		this.getCurrentNodeParameter('surveyId', { extractValue: true }),
	);
	const operation = this.getCurrentNodeParameter('operation');
	const response = await empirioApiRequest.call(this, 'GET', `/surveys/${surveyId}`);

	const published = response.published as { questions?: PublishedQuestion[] } | null | undefined;
	const questions = published?.questions ?? [];

	return questions
		.filter(
			(question): question is PublishedQuestion & { question_id: string } =>
				Boolean(question.question_id) &&
				!UNANSWERABLE_QUESTION_TYPES.has(question.type ?? '') &&
				// A matrix question is several sub-questions at once, which a
				// cross-tabulation of two questions has no cell layout for.
				(operation !== 'getCrosstab' || question.type !== 'matrix'),
		)
		.map((question) => ({
			name: question.question || question.question_id,
			value: question.question_id,
			description: question.type ?? undefined,
		}));
}
