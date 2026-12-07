import { describe, expect, it } from 'vitest';
import type { INodeProperties } from 'n8n-workflow';
import { surveyFields } from '../nodes/EmpirioAi/SurveyDescription';
import { createMockContext } from './helpers';

const SURVEY_ID = '3f8d4b21-7a95-4c6e-89b1-2d5e7f1c9a34';
const SESSION = '8c1d2e3f-4a5b-4c6d-8e7f-901a2b3c4d5e';
const PUBLISHED = [
	{ question_id: 'q_rating', question: 'Rate us', type: 'rating' },
	{ question_id: 'q_choice', question: 'Colour?', type: 'single-choice' },
	{ question_id: 'q_file', question: 'CV', type: 'file-upload' },
	{ question_id: 'q_email', question: 'Email', type: 'email' },
	{ question_id: 'q_phone', question: 'Phone', type: 'phone' },
	{ question_id: 'q_privacy', question: 'Privacy', type: 'privacy' },
	{ question_id: 'q_privacy_consent', question: 'Consent (legacy)', type: 'privacy-consent' },
	{ question_id: 'q_consent', question: 'Consent (legacy)', type: 'consent' },
];

/** Run Survey → Update → Share's preSends; `reads` counts the survey reads they made. */
async function run(
	value: Record<string, unknown>,
	{ mode = 'manual', timezone = 'Europe/Berlin' }: { mode?: string; timezone?: string } = {},
) {
	const parent = surveyFields.find(
		(field) => field.name === 'updateFields' && field.displayOptions?.show?.mode?.includes(mode),
	)!;
	const field = (parent.options as INodeProperties[]).find((field) => field.name === 'share')!;
	const mock = createMockContext({
		parameters: { surveyId: SURVEY_ID, updateFields: { share: value } },
		respond: () => ({ ok: true, data: { published: { questions: PUBLISHED } } }),
	});
	mock.context.getTimezone = () => timezone;
	let request = { url: '', body: {} };
	for (const action of field.routing!.send!.preSend!)
		request = (await action.call(mock.context, request)) as typeof request;
	return { body: request.body, reads: mock.requests.length };
}

async function sharing(value: Record<string, unknown>, mode = 'manual') {
	return (await run(value, { mode })).body;
}

/** The Results Link's Response Filter, in manual or AI mode. */
function resultsFilterField(mode = 'manual'): INodeProperties {
	const parent = surveyFields.find(
		(field) => field.name === 'updateFields' && field.displayOptions?.show?.mode?.includes(mode),
	)!;
	const share = (parent.options as INodeProperties[]).find((field) => field.name === 'share')!;
	const links = (share.options as INodeProperties[]).find((field) => field.name === 'links')!;
	const results = (links.options as INodeProperties[]).find((field) => field.name === 'results')!;
	return (results.options as INodeProperties[]).find((field) => field.name === 'filter')!;
}

it.each(['manual', 'ai'])('integrates the Share Links card into Survey Update in %s mode', async (mode) => {
	expect(await sharing({ links: { results: {}, presentation: true } }, mode)).toEqual({
		share: { links: { results: {}, presentation: {} } },
	});
	expect(
		await sharing({ links: { results: { charts: false, omitPersonal: false, filter: {} } } }, mode),
	).toEqual({ share: { links: { results: { charts: false, omit_personal: false, filter: {} } } } });
	expect(await sharing({}, mode)).toEqual({});
	expect(await sharing({ links: {} }, mode)).toEqual({});
});

describe('the results link Response Filter', () => {
	it.each(['manual', 'ai'])('is a builder in %s mode: dates, answer filters, then the response filters', (mode) => {
		const filter = resultsFilterField(mode);
		expect(filter.type).toBe('collection');
		const options = filter.options as INodeProperties[];
		expect(options.map((field) => field.name)).toEqual([
			'dateFrom',
			'dateTo',
			'answerFilters',
			'sessionIds',
			'scoreMin',
			'scoreMax',
			'passed',
			'urlParams',
			'abAssignment',
			'abSeen',
		]);
		const answers = options.find((field) => field.name === 'answerFilters')!;
		expect(answers.type).toBe('fixedCollection');
		expect(answers.displayOptions).toBeUndefined();
		const question = (answers.options as Array<{ values: INodeProperties[] }>)[0].values.find(
			(value) => value.name === 'questionId',
		)!;
		expect(question.typeOptions?.loadOptionsMethod).toBe('getResultsLinkFilterQuestions');
		expect(question.typeOptions?.loadOptionsDependsOn).toEqual(['surveyId.value']);
		expect(question.description).toMatch(/Email, phone and privacy questions cannot filter a results link/);
		// The node cannot see the survey mode, so each mode-only condition names its mode.
		expect(options.find((field) => field.name === 'sessionIds')!.description).toMatch(/^Live polls only/);
		for (const name of ['scoreMin', 'scoreMax', 'passed'])
			expect(options.find((field) => field.name === name)!.description).toMatch(/^Quizzes only/);
	});

	it('sends every added condition as share.links.results.filter, complete', async () => {
		const { body, reads } = await run({
			links: {
				results: {
					summary: true,
					filter: {
						dateFrom: '2026-12-01T09:00:00',
						dateTo: '2026-12-31',
						answerFilters: {
							filter: [
								{ questionId: 'q_rating', answer: '4' },
								{ questionId: 'q_file', match: 'answered' },
							],
						},
						sessionIds: ['null', SESSION],
						scoreMin: 2,
						scoreMax: 8,
						passed: 'yes',
						urlParams: { parameter: [{ name: 'source', value: 'newsletter' }] },
						abAssignment: { group: [{ testId: 'abt_intro', groupId: 'abg_control' }] },
						abSeen: 'abt_intro',
					},
				},
			},
		});
		expect(body).toEqual({
			share: {
				links: {
					results: {
						summary: true,
						filter: {
							date_from: '2026-12-01T09:00:00+01:00',
							date_to: '2026-12-31',
							answer_filters: [
								{ question_id: 'q_rating', answer: 4 },
								{ question_id: 'q_file', presence: 'answered' },
							],
							session_ids: [null, SESSION],
							score_min: 2,
							score_max: 8,
							passed: true,
							url_params: { source: 'newsletter' },
							ab_assignment: { abt_intro: 'abg_control' },
							ab_seen: ['abt_intro'],
						},
					},
				},
			},
		});
		expect(reads).toBe(1);
	});

	it('keeps the stored filter when left out and clears it when added without conditions', async () => {
		expect(await run({ links: { results: { charts: true } } })).toEqual({
			body: { share: { links: { results: { charts: true } } } },
			reads: 0,
		});
		expect(await run({ links: { results: { filter: {} } } })).toEqual({
			body: { share: { links: { results: { filter: {} } } } },
			reads: 0,
		});
		// "Passed the Quiz: Any" is no condition, so the filter still clears.
		expect((await run({ links: { results: { filter: { passed: 'any' } } } })).body).toEqual({
			share: { links: { results: { filter: {} } } },
		});
	});

	it('reads a picked date and time in the workflow time zone and passes dates and offsets as they are', async () => {
		const dates = async (dateFrom: unknown, timezone: string) =>
			((await run({ links: { results: { filter: { dateFrom } } } }, { timezone })).body as {
				share: { links: { results: { filter: Record<string, unknown> } } };
			}).share.links.results.filter;
		expect(await dates('2026-07-01T09:30:00', 'Europe/Berlin')).toEqual({ date_from: '2026-07-01T09:30:00+02:00' });
		expect(await dates('2026-12-01T09:30', 'America/New_York')).toEqual({ date_from: '2026-12-01T09:30:00-05:00' });
		expect(await dates('2026-12-01T09:30:00', 'UTC')).toEqual({ date_from: '2026-12-01T09:30:00+00:00' });
		expect(await dates('2026-12-01T09:30:00Z', 'Europe/Berlin')).toEqual({ date_from: '2026-12-01T09:30:00Z' });
		expect(await dates('2026-12-01', 'Europe/Berlin')).toEqual({ date_from: '2026-12-01' });
		expect(await dates(new Date('2026-12-01T08:30:00Z'), 'Europe/Berlin')).toEqual({
			date_from: '2026-12-01T08:30:00.000Z',
		});
		expect(await dates('', 'Europe/Berlin')).toEqual({});
		await expect(dates('yesterday', 'Europe/Berlin')).rejects.toThrow(/Date From/);
	});

	it('refuses email, phone and privacy questions and an answer on a file upload question', async () => {
		for (const questionId of ['q_email', 'q_phone', 'q_privacy', 'q_privacy_consent', 'q_consent'])
			await expect(
				run({
					links: { results: { filter: { answerFilters: { filter: [{ questionId, match: 'answered' }] } } } },
				}),
			).rejects.toThrow(/cannot filter a results link/);
		await expect(
			run({
				links: { results: { filter: { answerFilters: { filter: [{ questionId: 'q_file', answer: 'cv.pdf' }] } } } },
			}),
		).rejects.toThrow(/file upload question/);
	});

	it('refuses the old JSON filter rather than reading it', async () => {
		await expect(sharing({ links: { results: { filter: '{}' } } })).rejects.toThrow(/Response Filter/);
		await expect(sharing({ links: { results: { filter: '{"passed":true}' } } })).rejects.toThrow(
			/Response Filter/,
		);
	});

	it('reads the survey once when Share Links and Access Control are both added', async () => {
		const { body, reads } = await run({
			accessMode: 'code',
			links: { results: { filter: { answerFilters: { filter: [{ questionId: 'q_choice', answer: 'Red' }] } } } },
		});
		expect(body).toEqual({
			share: {
				access_mode: 'code',
				links: { results: { filter: { answer_filters: [{ question_id: 'q_choice', answer: 'Red' }] } } },
			},
		});
		expect(reads).toBe(1);
	});
});

it('renews the participant access code as share.links.participant', async () => {
	expect(await sharing({ links: { participant: { renewCode: true } } })).toEqual({
		share: { links: { participant: { renew_code: true } } },
	});
	expect(await sharing({ links: { participant: { renewCode: false } } })).toEqual({});
	expect(await sharing({ links: { participant: {} } })).toEqual({});
	await expect(sharing({ links: { participant: { renewCode: 'require' } } })).rejects.toThrow(
		/Renew Access Code/,
	);
});

it('offers the Share Links card with its tabs, then Access, as the web UI does', () => {
	const manual = surveyFields.find(
		(field) => field.name === 'updateFields' && field.displayOptions?.show?.mode?.includes('manual'),
	)!;
	const share = (manual.options as INodeProperties[]).find((field) => field.name === 'share')!;
	const fields = share.options as INodeProperties[];
	expect(fields.map((field) => field.name)).toEqual(['links', 'accessMode']);
	const links = fields[0].options as INodeProperties[];
	expect(links.map((field) => field.name)).toEqual(['participant', 'presentation', 'results']);
	expect(((links[0].options ?? []) as INodeProperties[]).map((field) => field.name)).toEqual(['renewCode']);
	expect(((links[2].options ?? []) as INodeProperties[]).map((field) => field.name)).toEqual([
		'summary',
		'charts',
		'responses',
		'omitPersonal',
		'filter',
	]);
});

it('sends the access mode as share.access_mode, manual mode only', async () => {
	for (const accessMode of ['open', 'code', 'invite_only'])
		expect(await sharing({ accessMode })).toEqual({ share: { access_mode: accessMode } });
	expect(await sharing({ accessMode: 'code', links: { participant: { renewCode: true } } })).toEqual({
		share: { access_mode: 'code', links: { participant: { renew_code: true } } },
	});
	await expect(sharing({ accessMode: 'closed' })).rejects.toThrow(/Access Control/);
	await expect(sharing({ accessMode: null })).rejects.toThrow(/Access Control/);
	// Adding the field stores its default, which keeps the current access mode.
	const manual = surveyFields.find(
		(field) => field.name === 'updateFields' && field.displayOptions?.show?.mode?.includes('manual'),
	)!;
	const manualShare = (manual.options as INodeProperties[]).find((field) => field.name === 'share')!;
	const accessMode = (manualShare.options as INodeProperties[]).find((field) => field.name === 'accessMode')!;
	expect(await sharing({ accessMode: accessMode.default })).toEqual({});
	expect(await sharing({ accessMode: '', links: { participant: { renewCode: true } } })).toEqual({
		share: { links: { participant: { renew_code: true } } },
	});
	const ai = surveyFields.find(
		(field) => field.name === 'updateFields' && field.displayOptions?.show?.mode?.includes('ai'),
	)!;
	const aiShare = (ai.options as INodeProperties[]).find((field) => field.name === 'share')!;
	expect((aiShare.options as INodeProperties[]).map((field) => field.name)).not.toContain(
		'accessMode',
	);
});

it('rejects a malformed filter and offers only the access mode on Create', async () => {
	await expect(sharing({ links: { results: { filter: [] } } })).rejects.toThrow(/Response Filter/);
	const create = surveyFields.find((field) => field.name === 'additionalFields')!;
	const share = (create.options as INodeProperties[]).find((field) => field.name === 'share')!;
	const fields = share.options as INodeProperties[];
	expect(fields.map((field) => field.name)).toEqual(['accessMode']);
	expect((fields[0].options as Array<{ value: string }>).map((option) => option.value).sort()).toEqual(['code', 'invite_only', 'open']);
	const ctx = createMockContext({ parameters: { additionalFields: { share: { accessMode: 'code' } } } }).context;
	let request = { url: '', body: {} };
	for (const action of share.routing!.send!.preSend!)
		request = (await action.call(ctx, request)) as typeof request;
	expect(request.body).toEqual({ share: { access_mode: 'code' } });
});
