import { beforeEach, describe, expect, it, vi } from 'vitest';

const { empirioApiRequestMock } = vi.hoisted(() => ({
	empirioApiRequestMock: vi.fn(),
}));

vi.mock('../nodes/shared/transport', () => ({
	empirioApiRequest: empirioApiRequestMock,
	toSurveyId: (_context: unknown, value: unknown) => String(value),
}));

import {
	getQuestions,
	getLogicRules,
	getResultsLinkFilterQuestions,
	getSurveyLocales,
	getRankingOptions,
} from '../nodes/EmpirioAi/QuestionOptions';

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

	it('offers real draft ranking option IDs grouped by their question for ordered solution rows', async () => {
		empirioApiRequestMock.mockResolvedValue({ draft: { questions: [
			{ question_id: 'rank', type: 'ranking', question: 'Order planets', options: [{ option_id: 'earth', label: 'Earth' }, { option_id: 'mars', label: 'Mars' }] },
			{ question_id: 'choice', type: 'single-choice', question: 'Pick', options: [{ option_id: 'other', label: 'Other' }] },
		] } });
		expect(await getRankingOptions.call(loadOptionsContext('update') as never)).toEqual([
			{ name: 'Order planets — 1. Earth', value: 'earth' }, { name: 'Order planets — 2. Mars', value: 'mars' },
		]);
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

	it('leaves email, phone and privacy questions out of the results link filter dropdown', async () => {
		empirioApiRequestMock.mockResolvedValueOnce({
			published: {
				questions: [
					{ question_id: 'q-intro', question: 'Welcome', type: 'content' },
					{ question_id: 'q-choice', question: 'Choice', type: 'single-choice' },
					{ question_id: 'q-email', question: 'Email', type: 'email' },
					{ question_id: 'q-phone', question: 'Phone', type: 'phone' },
					{ question_id: 'q-privacy', question: 'Privacy', type: 'privacy' },
					{ question_id: 'q-privacy-consent', question: 'Consent', type: 'privacy-consent' },
					{ question_id: 'q-consent', question: 'Consent', type: 'consent' },
					{ question_id: 'q-file', question: 'CV', type: 'file-upload' },
					{ question_id: 'q-matrix', question: 'Matrix', type: 'matrix' },
				],
			},
		});
		const result = await getResultsLinkFilterQuestions.call(loadOptionsContext('update') as never);

		expect(result.map((option) => option.value)).toEqual(['q-choice', 'q-file', 'q-matrix']);
	});

	it('returns no choices before the survey has ever been published', async () => {
		empirioApiRequestMock.mockResolvedValueOnce({ published: null });

		await expect(getQuestions.call(loadOptionsContext('getAggregates') as never)).resolves.toEqual(
			[],
		);
	});
});

it('says a question is answered where a URL parameter is set', async () => {
	empirioApiRequestMock.mockResolvedValueOnce({
		draft: {
			questions: [{ question_id: 'q_file', type: 'file-upload', question: 'Lebenslauf' }],
			logic_rules: [
				{ rule_id: 'rule_q', question_id: 'q_file', condition: 'is-not-set', values: [], action: 'end-survey' },
			],
		},
	});
	const result = await getLogicRules.call(loadOptionsContext('update') as never);
	expect(result[0].name).toContain('is not answered');
	expect(result[0].name).not.toContain('is not set');
});

it('names URL sources and page targets in rule choices without a question source', async () => {
	empirioApiRequestMock.mockResolvedValueOnce({
		draft: {
			questions: [],
			logic_rules: [
				{
					rule_id: 'rule_url',
					url_param: 'segment',
					condition: 'is-set',
					values: [],
					action: 'show-page',
					target_page_id: 'page_a',
				},
			],
		},
	});
	const result = await getLogicRules.call(loadOptionsContext('update') as never);
	expect(result[0].name).toContain('URL parameter segment is set');
	expect(result[0].name).toContain('show page page_a');
	expect(result[0].name).not.toContain('undefined');
});

it('offers the additional languages of the Language card', async () => {
	empirioApiRequestMock.mockResolvedValueOnce({
		draft: { settings: { language: { master_locale: 'en-US', additional_locales: ['de-DE', 'xx-YY'] } } },
	});
	const result = await getSurveyLocales.call(loadOptionsContext('updateSurvey') as never);
	expect(result).toEqual([
		{ name: 'German (Germany)', value: 'de-DE' },
		{ name: 'xx-YY', value: 'xx-YY' },
	]);
});
