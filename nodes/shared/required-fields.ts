/**
 * Fields the API requires per question type.
 *
 * A mirror of `QUESTION_CANONICAL_INVARIANTS_BY_TYPE` in
 * `supabase/functions/_shared/question-types.ts`, which this package cannot
 * import: it ships to npm on its own and must stay dependency-free. The copy is
 * held to the original by the parity test in
 * `shared/__tests__/question-required-fields-parity.test.ts`, which reads this
 * constant and fails if the two ever disagree.
 *
 * Declarative on purpose. The checks used to be four separate `if` branches, so
 * a new question type could be added to the picker while its requirement was
 * quietly forgotten — and nothing outside the node could see what it enforced.
 */
export const REQUIRED_FIELDS_BY_TYPE: Record<string, readonly string[]> = {
	'single-choice': ['options'],
	'multiple-choice': ['options'],
	'image-single-choice': ['options'],
	'image-multiple-choice': ['options'],
	dropdown: ['options'],
	ranking: ['options'],
	'text-rating': ['matrix_columns'],
	matrix: ['matrix_rows', 'matrix_columns'],
	content: ['content'],
	privacy: ['content'],
};
