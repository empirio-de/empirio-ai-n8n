import type { IDataObject, INodeProperties } from 'n8n-workflow';
import { describe, expect, it } from 'vitest';

import { buildQuestionsIntoBody } from '../nodes/EmpirioAi/GenericFunctions';
import { questionEntryFields } from '../nodes/EmpirioAi/QuestionBuilder';

/**
 * **Minimum Selections** and **Required** are two independent form controls
 * whose values are not independent at all.
 *
 * `supabase/functions/_shared/survey-validation.ts:591-601` promotes a
 * `multiple-choice` question with `minSelections >= 1` to required whenever it
 * is visible — an empty answer can never satisfy the minimum, so there is
 * nothing else it could mean. A survey built with the minimum set and
 * **Required** off therefore ships a question the respondent cannot skip while
 * every surface that reports `is_required` says they can, and a respondent who
 * does skip it is answered `400 VALIDATION_REQUIRED` on a question the author
 * believes is optional.
 *
 * The builder is the only place in the package that sees both values at once,
 * so it is where the contradiction is caught.
 */

/** Run the builder over one question entry. */
async function build(entry: IDataObject) {
	const context = {
		getNodeParameter: (name: string, fallback?: unknown) => {
			if (name === 'questionInput') return 'builder';
			if (name === 'questionsBuilder') return { question: [entry] };
			return fallback;
		},
		getNode: () => ({ name: 'empirio.ai' }),
	};

	return await buildQuestionsIntoBody.call(context as never, { url: '' } as never);
}

const CHECKBOX: IDataObject = {
	type: 'multiple-choice',
	question: 'Which features do you use?',
	options: { entry: [{ label: 'Surveys' }, { label: 'Reports' }, { label: 'Exports' }] },
	limitSelections: true,
};

describe('Minimum Selections with Required off', () => {
	it('refuses the pair, naming both fields', async () => {
		await expect(build({ ...CHECKBOX, minSelections: 1, required: false })).rejects.toThrow(
			/Minimum Selections/,
		);
		await expect(build({ ...CHECKBOX, minSelections: 2, required: false })).rejects.toThrow(
			/Required/,
		);
	});

	it('refuses it when Required was never set at all', async () => {
		await expect(build({ ...CHECKBOX, minSelections: 1 })).rejects.toThrow(
			/Minimum Selections/,
		);
	});

	/**
	 * Both spellings of "mandatory, at least N" produce the identical survey —
	 * the validator promotes either one — so refusing costs no expressiveness.
	 * There is no survey this makes unreachable; there is only a survey whose
	 * two fields now agree with each other.
	 */
	it('accepts the same question once Required is on', async () => {
		const options = await build({ ...CHECKBOX, minSelections: 1, required: true });

		expect((options.body as IDataObject).questions).toEqual([
			{
				type: 'multiple-choice',
				question: 'Which features do you use?',
				required: true,
				options: ['Surveys', 'Reports', 'Exports'],
				min_selections: 1,
			},
		]);
	});

	it('leaves a genuinely optional checkbox alone', async () => {
		const options = await build({ ...CHECKBOX, minSelections: 0, maxSelections: 2 });

		expect((options.body as IDataObject).questions).toEqual([
			{
				type: 'multiple-choice',
				question: 'Which features do you use?',
				options: ['Surveys', 'Reports', 'Exports'],
				max_selections: 2,
			},
		]);
	});

	// A maximum places no obligation on the respondent, so it never interacts
	// with Required.
	it('does not touch Maximum Selections', async () => {
		await expect(
			build({ ...CHECKBOX, maxSelections: 2, required: false }),
		).resolves.toBeDefined();
	});

	/**
	 * The refusal happens at run time, which is too late to be the only
	 * warning: the author sets the value in the editor and finds out on the
	 * next execution. The field text carries the interaction so it is readable
	 * where it is set.
	 */
	it('states the interaction in the field description', () => {
		const field = (questionEntryFields as INodeProperties[]).find(
			(candidate) => candidate.name === 'minSelections',
		);

		expect(field?.description).toMatch(/required/i);
	});
});

describe('Limit Number of Selections', () => {
	it('shows and sends the minimum and maximum only while it is on, as the web UI does', async () => {
		const names = (questionEntryFields as INodeProperties[]).map((field) => field.name);
		expect(names.indexOf('limitSelections')).toBe(names.indexOf('minSelections') - 1);
		for (const name of ['minSelections', 'maxSelections'])
			expect(
				(questionEntryFields as INodeProperties[]).find((field) => field.name === name)?.displayOptions?.show,
			).toMatchObject({ limitSelections: [true] });
		const off = await build({ ...CHECKBOX, limitSelections: false, minSelections: 1, maxSelections: 2 });
		expect(((off.body as IDataObject).questions as IDataObject[])[0]).not.toHaveProperty('max_selections');
		const on = await build({ ...CHECKBOX, required: true, minSelections: 1, maxSelections: 2 });
		expect(((on.body as IDataObject).questions as IDataObject[])[0]).toMatchObject({
			min_selections: 1,
			max_selections: 2,
		});
	});

	it('follows the question settings dialog in the question form', () => {
		expect((questionEntryFields as INodeProperties[]).map((field) => field.name).slice(0, 3)).toEqual([
			'type',
			'question',
			'subtitle',
		]);
		const names = (questionEntryFields as INodeProperties[]).map((field) => field.name);
		const dialog = ['required', 'allowOther', 'randomizeOptions', 'limitSelections', 'minSelections', 'maxSelections', 'randomizeRows'];
		expect(names.slice(names.indexOf('required'), names.indexOf('required') + dialog.length)).toEqual(dialog);
		expect(names.indexOf('privacyCheckboxLabel')).toBeLessThan(names.indexOf('required'));
	});
});
