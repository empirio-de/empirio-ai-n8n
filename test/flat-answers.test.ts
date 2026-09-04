import { describe, expect, it } from 'vitest';

import {
	type AnswerCellEntry,
	buildFlatAnswers,
	FLAT_ENVELOPE_KEYS,
} from '../nodes/shared/flat-answers';

/** Cell list for a colour question, a features checkbox with "other", and a matrix. */
const CELLS: AnswerCellEntry[] = [
	{ question_id: 'q-1', question_title: 'Color?', question_type: 'single-choice', value: 'Blue' },
	{
		question_id: 'q-2',
		question_title: 'Features?',
		question_type: 'multiple-choice',
		option_id: 'opt_pricing',
		option_label: 'Pricing',
		value: true,
	},
	{
		question_id: 'q-2',
		question_title: 'Features?',
		question_type: 'multiple-choice',
		option_id: 'opt_speed',
		option_label: 'Speed',
		value: false,
	},
	{
		question_id: 'q-2',
		question_title: 'Features?',
		question_type: 'multiple-choice',
		other_text: 'Custom other',
	},
	{
		question_id: 'q-3',
		question_title: 'Rate',
		question_type: 'matrix',
		row_id: 'row_quality',
		row_label: 'Quality',
		selected_column_id: 'col_excellent',
		value: 'Excellent',
	},
];

/**
 * The same questions, but with nothing typed into the "other" field — which is
 * what an unanswered `q-2` actually looks like. The tests below strip
 * `answers_flat` down to simulate a skipped question, and a companion cell
 * still claiming free text would contradict that.
 */
const CELLS_WITHOUT_OTHER: AnswerCellEntry[] = CELLS.map((cell) =>
	'other_text' in cell ? { ...cell, other_text: null } : cell,
);

// Keyed by question ID and by nothing else, which is all `answers_flat` can
// hold: the submit endpoint rejects any other key. The free text of q-2's
// "other" therefore lives in the cell list above, not here.
const FLAT = {
	'q-1': 'Blue',
	'q-2': ['Pricing'],
	'q-3': { Quality: 'Excellent' },
};

describe('buildFlatAnswers', () => {
	it('keys answers by question title', () => {
		expect(buildFlatAnswers(FLAT, CELLS, false)).toEqual({
			'Color?': 'Blue',
			'Features?': ['Pricing'],
			'Features? (Other)': 'Custom other',
			Rate: { Quality: 'Excellent' },
		});
	});

	it('collapses the many cells of one question into a single key', () => {
		// q-2 contributes four cells; the flat item gets one answer key plus the
		// "other" companion, never one key per option.
		const flat = buildFlatAnswers(FLAT, CELLS, false);

		expect(Object.keys(flat).filter((key) => key.startsWith('Features?'))).toEqual([
			'Features?',
			'Features? (Other)',
		]);
	});

	it('follows the survey order of the cell list, not the stored answer order', () => {
		const shuffled = { 'q-3': { Quality: 'Excellent' }, 'q-1': 'Blue' };

		expect(Object.keys(buildFlatAnswers(shuffled, CELLS_WITHOUT_OTHER, false))).toEqual([
			'Color?',
			'Rate',
		]);
	});

	it('omits unanswered questions by default', () => {
		const partial = { 'q-1': 'Blue' };

		expect(buildFlatAnswers(partial, CELLS_WITHOUT_OTHER, false)).toEqual({ 'Color?': 'Blue' });
	});

	it('emits null for unanswered questions when asked to', () => {
		// The point of the option: every response yields the same keys, so a
		// downstream spreadsheet node keeps its columns aligned.
		const partial = { 'q-1': 'Blue' };

		expect(buildFlatAnswers(partial, CELLS_WITHOUT_OTHER, true)).toEqual({
			'Color?': 'Blue',
			'Features?': null,
			'Features? (Other)': null,
			Rate: null,
		});
	});

	it('only offers an "other" key for questions that have an other companion', () => {
		// q-1 and q-3 carry no `other_text` cell, so no companion is invented.
		const flat = buildFlatAnswers({}, CELLS_WITHOUT_OTHER, true);

		expect(Object.keys(flat)).toEqual([
			'Color?',
			'Features?',
			'Features? (Other)',
			'Rate',
		]);
	});

	it('disambiguates two questions that share a title', () => {
		const cells: AnswerCellEntry[] = [
			{ question_id: 'q-1', question_title: 'Comments?' },
			{ question_id: 'q-2', question_title: 'Comments?' },
			{ question_id: 'q-3', question_title: 'Comments?' },
		];

		expect(buildFlatAnswers({ 'q-1': 'a', 'q-2': 'b', 'q-3': 'c' }, cells, false)).toEqual({
			'Comments?': 'a',
			'Comments? (2)': 'b',
			'Comments? (3)': 'c',
		});
	});

	it('keeps a duplicated title on the same key no matter what was answered', () => {
		// The suffix must depend on the survey, not on this respondent. If the
		// key were only claimed for answered questions, q-2's answer would land
		// on 'Comments?' whenever q-1 was skipped — the key that carries q-1's
		// answer on every other response.
		const cells: AnswerCellEntry[] = [
			{ question_id: 'q-1', question_title: 'Comments?' },
			{ question_id: 'q-2', question_title: 'Comments?' },
		];

		expect(buildFlatAnswers({ 'q-1': 'a', 'q-2': 'b' }, cells, false)).toEqual({
			'Comments?': 'a',
			'Comments? (2)': 'b',
		});
		expect(buildFlatAnswers({ 'q-2': 'b' }, cells, false)).toEqual({ 'Comments? (2)': 'b' });
		expect(buildFlatAnswers({ 'q-1': 'a' }, cells, false)).toEqual({ 'Comments?': 'a' });
	});

	it('keeps the "(Other)" companion key stable too', () => {
		const unused: AnswerCellEntry[] = [
			{ question_id: 'q-1', question_title: 'Source?', other_text: null },
			{ question_id: 'q-2', question_title: 'Source? (Other)' },
		];
		const used: AnswerCellEntry[] = [
			{ question_id: 'q-1', question_title: 'Source?', other_text: 'radio' },
			{ question_id: 'q-2', question_title: 'Source? (Other)' },
		];

		// q-1's companion claims 'Source? (Other)' whether or not it holds text,
		// so q-2 — whose title happens to read the same — is pushed to the suffix
		// on every response rather than only on some.
		expect(buildFlatAnswers({ 'q-2': 'x' }, unused, false)).toEqual({
			'Source? (Other) (2)': 'x',
		});
		expect(buildFlatAnswers({ 'q-2': 'x' }, used, false)).toEqual({
			'Source? (Other)': 'radio',
			'Source? (Other) (2)': 'x',
		});
	});

	it('suffixes the "(Other)" companion with the key its question actually got', () => {
		// The title collides with an envelope key, so the question itself lands on
		// `survey_title (2)`. Deriving the companion from the raw title instead
		// filed the free text under `survey_title (Other)`, which reads as the
		// companion of the envelope's `survey_title` — a key belonging to
		// something else entirely.
		const cells: AnswerCellEntry[] = [
			{ question_id: 'q-1', question_title: 'survey_title', other_text: 'Ganz eigene Meinung' },
		];

		expect(buildFlatAnswers({ 'q-1': 'Sonstiges' }, cells, false)).toEqual({
			'survey_title (2)': 'Sonstiges',
			'survey_title (2) (Other)': 'Ganz eigene Meinung',
		});
	});

	it('gives each of two questions sharing a title its own companion', () => {
		const cells: AnswerCellEntry[] = [
			{ question_id: 'q-1', question_title: 'Comments?', other_text: 'first' },
			{ question_id: 'q-2', question_title: 'Comments?', other_text: 'second' },
		];

		expect(buildFlatAnswers({ 'q-1': 'a', 'q-2': 'b' }, cells, false)).toEqual({
			'Comments?': 'a',
			'Comments? (Other)': 'first',
			'Comments? (2)': 'b',
			'Comments? (2) (Other)': 'second',
		});
	});

	it('takes the "other" text from the cell list when answers_flat has no companion key', () => {
		// A single-select "other" answer is stored inline as the main value, with
		// no `<id>_other` key beside it — only the cell list carries the free
		// text. Reading just `answers_flat` would drop the companion entirely,
		// and with includeUnanswered on it would report `null` for a question the
		// respondent did answer with free text.
		const cells: AnswerCellEntry[] = [
			{ question_id: 'q-1', question_title: 'Wie zufrieden?', value: 'Ganz eigene Meinung' },
			{ question_id: 'q-1', question_title: 'Wie zufrieden?', other_text: 'Ganz eigene Meinung' },
		];

		expect(buildFlatAnswers({ 'q-1': 'Ganz eigene Meinung' }, cells, false)).toEqual({
			'Wie zufrieden?': 'Ganz eigene Meinung',
			'Wie zufrieden? (Other)': 'Ganz eigene Meinung',
		});
	});

	it('omits an unused "other" companion unless unanswered questions are included', () => {
		const cells: AnswerCellEntry[] = [
			{ question_id: 'q-1', question_title: 'Source?', value: 'Radio' },
			{ question_id: 'q-1', question_title: 'Source?', other_text: null },
		];

		expect(buildFlatAnswers({ 'q-1': 'Radio' }, cells, false)).toEqual({ 'Source?': 'Radio' });
		expect(buildFlatAnswers({ 'q-1': 'Radio' }, cells, true)).toEqual({
			'Source?': 'Radio',
			'Source? (Other)': null,
		});
	});

	it('falls back to the question ID for all three kinds of missing title', () => {
		// `cellToAnswerCellEntry` writes `question.question ?? null`, so a title
		// that was never set arrives as `null` — not as an empty string, and not
		// as an absent key. All three read the same way here, and the README's
		// list of when a `q-…` key can still turn up counts all three.
		const cells: AnswerCellEntry[] = [
			{ question_id: 'q-null', question_title: null },
			{ question_id: 'q-empty', question_title: '   ' },
			{ question_id: 'q-absent' },
		];

		expect(
			buildFlatAnswers({ 'q-null': 'a', 'q-empty': 'b', 'q-absent': 'c' }, cells, false),
		).toEqual({ 'q-null': 'a', 'q-empty': 'b', 'q-absent': 'c' });
	});

	it('keeps an answer to a question titled __proto__', () => {
		// Assigning `flat.__proto__ = value` hits Object.prototype's accessor and
		// creates no own property, so the answer would vanish from the item.
		const cells: AnswerCellEntry[] = [{ question_id: 'q-1', question_title: '__proto__' }];

		const flat = buildFlatAnswers({ 'q-1': { Quality: 'Excellent' } }, cells, false);

		expect(Object.keys(flat)).toEqual(['__proto__']);
		expect(Object.getOwnPropertyDescriptor(flat, '__proto__')?.value).toEqual({
			Quality: 'Excellent',
		});
		// The item is spread into the emitted JSON, which copies own properties.
		expect(Object.keys({ ...flat })).toEqual(['__proto__']);
	});

	it('keeps an orphaned answer whose question ID is __proto__', () => {
		const answersFlat = JSON.parse('{"__proto__": "kept"}') as Record<string, unknown>;

		expect(Object.keys(buildFlatAnswers(answersFlat, [], false))).toEqual(['__proto__']);
	});

	it('does not let a question title overwrite an envelope field', () => {
		// With question-ID keys this was unreachable. Titles are author-written,
		// so a question literally named `survey_title` can collide with the
		// envelope key the flat item is spread into.
		const cells: AnswerCellEntry[] = [{ question_id: 'q-1', question_title: 'survey_title' }];

		expect(buildFlatAnswers({ 'q-1': 'Answer' }, cells, false)).toEqual({
			'survey_title (2)': 'Answer',
		});
	});

	it('reserves every envelope key', () => {
		const cells: AnswerCellEntry[] = FLAT_ENVELOPE_KEYS.map((key, index) => ({
			question_id: `q-${index}`,
			question_title: key,
		}));
		const answersFlat = Object.fromEntries(FLAT_ENVELOPE_KEYS.map((_, i) => [`q-${i}`, i]));

		const flat = buildFlatAnswers(answersFlat, cells, false);

		expect(Object.keys(flat)).toEqual(FLAT_ENVELOPE_KEYS.map((key) => `${key} (2)`));
	});

	it('keeps the question ID as the key for answers the cell list does not describe', () => {
		// The cell list drops answers whose question was deleted from the survey,
		// so there is no title to key them by — dropping them too would hide data.
		const withOrphan = { ...FLAT, 'q-deleted': 'Orphaned answer' };

		expect(buildFlatAnswers(withOrphan, CELLS, false)['q-deleted']).toBe('Orphaned answer');
	});

	it('falls back to question IDs when the delivery carries no cell list', () => {
		expect(buildFlatAnswers(FLAT, [], false)).toEqual(FLAT);
	});

	it('falls back to the question ID when a question has no title', () => {
		const cells: AnswerCellEntry[] = [
			{ question_id: 'q-1', question_title: null },
			{ question_id: 'q-2', question_title: '   ' },
		];

		expect(buildFlatAnswers({ 'q-1': 'a', 'q-2': 'b' }, cells, false)).toEqual({
			'q-1': 'a',
			'q-2': 'b',
		});
	});

	it('passes values through untouched', () => {
		// Values come from `answers_flat` verbatim — this module resolves keys,
		// never values, so there is no second implementation to drift.
		const cells: AnswerCellEntry[] = [{ question_id: 'q-1', question_title: 'Rate' }];
		const value = { Quality: 'Excellent', 'N/A': 'Yes', 'N/A (2)': 'No' };

		expect(buildFlatAnswers({ 'q-1': value }, cells, false).Rate).toBe(value);
	});

	it('ignores cell entries without a usable question ID', () => {
		const cells = [
			{ question_title: 'No id' },
			{ question_id: '', question_title: 'Empty id' },
			{ question_id: 'q-1', question_title: 'Color?' },
		] as AnswerCellEntry[];

		expect(buildFlatAnswers({ 'q-1': 'Blue' }, cells, false)).toEqual({ 'Color?': 'Blue' });
	});

	it('does not inherit keys from Object.prototype', () => {
		// `hasOwnProperty` rather than `in`: a question answered "constructor"
		// must not read a value off the prototype chain.
		const cells: AnswerCellEntry[] = [{ question_id: 'constructor', question_title: 'Tricky' }];

		expect(buildFlatAnswers({}, cells, false)).toEqual({});
	});
});
