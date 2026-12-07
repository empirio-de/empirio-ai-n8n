import type { IHttpRequestOptions } from 'n8n-workflow';
import { describe, expect, it } from 'vitest';
import { setSurveyModeIntoBody, surveyModeFields } from '../nodes/EmpirioAi/SurveyModeDescription';
import { createMockContext } from './helpers';
async function build(surveyMode: unknown, version: unknown) {
	const { context } = createMockContext({ parameters: { surveyMode, version } });
	return (await setSurveyModeIntoBody.call(context, { url: '', body: {} } as IHttpRequestOptions))
		.body;
}
describe('canonical mode changes', () => {
	it('sends an explicit canonical version with the selected mode', async () => {
		expect(await build('live', 8)).toEqual({ survey_mode: 'live', version: 8 });
	});
	it.each([0, 1.5, 'bad', 2147483648, true])('refuses invalid version %p', async (version) => {
		await expect(build('quiz', version)).rejects.toThrow(/Canonical Version/);
	});
	it.each(['', null, undefined])('refuses a missing version %p', async (version) => {
		await expect(build('quiz', version)).rejects.toThrow(/Canonical Version is missing/);
	});
	it('starts Canonical Version empty, so a stale default is never sent', () => {
		const field = surveyModeFields.find((candidate) => candidate.name === 'version')!;
		expect(field.default).toBe('');
		expect(field.hint).toMatch(/Survey → Get/);
	});
	it('refuses unsupported modes', async () => {
		await expect(build('unknown', 8)).rejects.toThrow();
	});
});
