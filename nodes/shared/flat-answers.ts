import type { IDataObject } from 'n8n-workflow';

/**
 * Build the readable flat item emitted by the trigger's `Flat Answers` output.
 *
 * empirio delivers the same response twice: `response.answers_flat`, an
 * addressable `question_id -> label-resolved value` record, and
 * `response.answers`, the per-cell list. The flat mode keys on the **question
 * title** rather than the question ID, because a flat item exists to be
 * mapped by hand in the next node — and n8n's field picker shows the key
 * itself, with no separate label to fall back on. A column of
 * `q_a3f8d1b24e5c…` keys is not mappable by a human.
 *
 * Values are taken verbatim from `answers_flat`; the cell list is read for the
 * `question_id -> question_title` mapping, for the question order, and for the
 * free text of an "Other" answer, which `answers_flat` does not carry.
 * Re-aggregating the cells here would be a second implementation of the
 * option-label resolution semantics, and the two would drift.
 *
 * The item also carries `answers_flat` itself, for stable question-ID keys.
 * `Full Payload` additionally carries the per-cell option and row identifiers.
 */

/** One entry of the delivery's `response.answers` cell list. */
export interface AnswerCellEntry {
	question_id?: string;
	question_title?: string | null;
	other_text?: unknown;
	[key: string]: unknown;
}

/**
 * Keys the flat item carries alongside the answers.
 *
 * Seeding the collision set with these is what stops a question titled
 * "Survey Title" from silently overwriting the envelope's `survey_title`.
 * With question-ID keys this collision was impossible; keying on
 * author-written titles makes it reachable. Listed even when a delivery leaves
 * them out, so a title's suffix does not depend on which of them a response
 * carries; a delivery field missing from this list is reserved when present.
 */
export const FLAT_ENVELOPE_KEYS = [
	'event',
	'delivery_id',
	'survey_id',
	'survey_title',
	'survey_version',
	'completed_at',
	'response_id',
	'locale',
	'duration_seconds',
	'ended_by_logic',
	'survey_mode',
	'session_id',
	'session_name',
	'url_params',
	'ab_assignment',
	'ab_seen',
	'quiz_score',
	'quiz_max_score',
	'quiz_percentage',
	'quiz_passed',
	'quiz_definition_version',
	'quiz_result',
	'answers_flat',
] as const;

/** Suffix shown for that companion in the flat item, matching the Zapier field labels. */
const OTHER_LABEL_SUFFIX = ' (Other)';

function hasKey(record: IDataObject, key: string): boolean {
	return Object.prototype.hasOwnProperty.call(record, key);
}

/**
 * Claim `desired`, appending " (2)", " (3)" … until it is free.
 *
 * Two questions may legitimately carry the same title, and a title may
 * collide with an envelope key. Both are the same problem — a key that is
 * already spoken for — so both get the same counter, which is also the
 * convention empirio uses for duplicate matrix row labels.
 */
function claimKey(desired: string, taken: Set<string>): string {
	let candidate = desired;
	let counter = 2;
	while (taken.has(candidate)) {
		candidate = `${desired} (${counter})`;
		counter += 1;
	}
	taken.add(candidate);
	return candidate;
}

interface QuestionFromCells {
	questionId: string;
	title: string;
	hasOtherCompanion: boolean;
	/** Free text from the companion cell, or null when the respondent typed none. */
	otherText: unknown;
}

/**
 * Read the question order, titles and `allowOther` companions out of the cell
 * list. A question contributes several cells (one per option, matrix row or
 * rank position), so entries are collapsed by `question_id` with their first
 * appearance deciding the order.
 */
function questionsFromCells(answers: readonly AnswerCellEntry[]): QuestionFromCells[] {
	const byId = new Map<string, QuestionFromCells>();

	for (const entry of answers) {
		const questionId = entry?.question_id;
		if (typeof questionId !== 'string' || questionId.length === 0) {
			continue;
		}

		let question = byId.get(questionId);
		if (question === undefined) {
			const rawTitle = typeof entry.question_title === 'string' ? entry.question_title.trim() : '';
			question = {
				questionId,
				// An untitled question still needs a key, and the ID is the only
				// other thing that identifies it.
				title: rawTitle.length > 0 ? rawTitle : questionId,
				hasOtherCompanion: false,
				otherText: null,
			};
			byId.set(questionId, question);
		}

		// The companion cell is emitted for every `allowOther` question, whether
		// or not the respondent used it — so its presence is what tells us the
		// question has an "Other" field at all — and it is where the free text
		// comes from. It is the only place that free text exists: `answers_flat`
		// is keyed by question ID alone, and a single-select "other" answer is
		// stored inline as the main value with nothing to mark it as free text.
		if (hasKey(entry as IDataObject, 'other_text')) {
			question.hasOtherCompanion = true;
			if (entry.other_text !== null && entry.other_text !== undefined) {
				question.otherText = entry.other_text;
			}
		}
	}

	return [...byId.values()];
}

/**
 * Rewrite `answers_flat` so every key is a question title.
 *
 * @param answersFlat       The delivery's `response.answers_flat` record.
 * @param answers           The delivery's `response.answers` cell list.
 * @param includeUnanswered Emit a `null` for questions the respondent left
 *                          unanswered, so every response yields the same key
 *                          set. Without it the item shape varies per response
 *                          and column-mapping nodes downstream shift.
 * @param reserved          Further keys the item carries beside the answers,
 *                          on top of {@link FLAT_ENVELOPE_KEYS}.
 */
export function buildFlatAnswers(
	answersFlat: IDataObject,
	answers: readonly AnswerCellEntry[],
	includeUnanswered: boolean,
	reserved: Iterable<string> = [],
): IDataObject {
	// Collected as pairs rather than assigned onto an object: a question titled
	// `__proto__` would hit `Object.prototype`'s accessor on assignment and
	// create no own property at all, silently dropping the answer.
	// `Object.fromEntries` defines own properties instead.
	const entries: Array<[string, unknown]> = [];
	const taken = new Set<string>([...FLAT_ENVELOPE_KEYS, ...reserved]);
	const consumed = new Set<string>();

	// Survey order, which is the order the cell list is built in.
	for (const question of questionsFromCells(answers)) {
		const { questionId, title } = question;

		// The key is claimed for every question the survey defines, answered or
		// not. Claiming only for answered ones would make the suffix of a
		// duplicated title depend on which *other* questions this particular
		// respondent happened to answer: with two questions titled "Comments?",
		// the second one's answer would arrive under `Comments? (2)` when both
		// were answered and under `Comments?` when the first was skipped. That
		// is a wrong value under a right-looking key — worse than the missing
		// key `includeUnanswered` exists to prevent.
		const key = claimKey(title, taken);
		const answered = hasKey(answersFlat, questionId);
		if (answered || includeUnanswered) {
			entries.push([key, answered ? answersFlat[questionId] : null]);
		}
		consumed.add(questionId);

		if (question.hasOtherCompanion) {
			// Built from the key the question actually got, not from its raw title.
			// With three questions titled "Comments?", the third one's answer lands
			// under `Comments? (3)` — deriving its free text from the title would
			// file it under `Comments? (Other) (2)`, which reads as the companion of
			// a different question. Suffixing the claimed key keeps the pair
			// together as `Comments? (3) (Other)`.
			const companionKey = claimKey(`${key}${OTHER_LABEL_SUFFIX}`, taken);
			const otherValue = question.otherText;
			if (otherValue !== null || includeUnanswered) {
				entries.push([companionKey, otherValue]);
			}
		}
	}

	// Anything the cell list did not describe keeps its original key. This is
	// how answers to questions that were deleted from the survey stay visible —
	// the cell list drops them, so there is no title to key them by. It is also
	// the fallback that keeps the node working if a delivery ever arrives
	// without a cell list.
	for (const [key, value] of Object.entries(answersFlat)) {
		if (consumed.has(key)) {
			continue;
		}
		entries.push([claimKey(key, taken), value]);
	}

	return Object.fromEntries(entries) as IDataObject;
}
