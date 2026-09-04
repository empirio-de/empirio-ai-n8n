import { beforeEach, describe, expect, it, vi } from 'vitest';

const { empirioApiRequestMock } = vi.hoisted(() => ({
	empirioApiRequestMock: vi.fn(),
}));

vi.mock('../nodes/shared/transport', () => ({
	empirioApiRequest: empirioApiRequestMock,
	toSurveyId: (_context: unknown, value: unknown) => String(value),
}));

import { getQuestions } from '../nodes/EmpirioAi/QuestionOptions';

function loadOptionsContext(operation: string) {
	return {
		getCurrentNodeParameter(name: string) {
			if (name === 'surveyId') return 'survey-1';
			if (name === 'operation') return operation;
			return undefined;
		},
	};
}

describe('question load options', () => {
	beforeEach(() => {
		empirioApiRequestMock.mockReset();
		empirioApiRequestMock.mockResolvedValue({
			published: {
				questions: [
					{ question_id: 'q-intro', question: 'Welcome', type: 'content' },
					{ question_id: 'q-choice', question: 'Choice', type: 'single-choice' },
					{ question_id: 'q-matrix', question: 'Matrix', type: 'matrix' },
				],
			},
		});
	});

	// A content block is a heading or a paragraph between two questions. The
	// catalogue lists it because it is part of the survey, but it holds no
	// answers, so aggregating or cross-tabulating it returns nothing — and it
	// usually sits first, which put it at the top of both dropdowns.
	it.each(['getAggregates', 'getCrosstab'])(
		'omits content blocks from the %s dropdown',
		async (operation) => {
			const result = await getQuestions.call(loadOptionsContext(operation) as never);

			expect(result.map((option) => option.value)).not.toContain('q-intro');
		},
	);

	it('omits matrix questions from crosstab axes', async () => {
		const result = await getQuestions.call(loadOptionsContext('getCrosstab') as never);

		expect(result.map((option) => option.value)).toEqual(['q-choice']);
	});

	it('keeps matrix questions available for aggregate filters', async () => {
		const result = await getQuestions.call(loadOptionsContext('getAggregates') as never);

		expect(result.map((option) => option.value)).toEqual(['q-choice', 'q-matrix']);
	});

	it('returns no choices before the survey has ever been published', async () => {
		empirioApiRequestMock.mockResolvedValueOnce({ published: null });

		await expect(getQuestions.call(loadOptionsContext('getAggregates') as never)).resolves.toEqual(
			[],
		);
	});
});
