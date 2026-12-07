import {
	NodeOperationError,
	type IDataObject,
	type IExecuteSingleFunctions,
	type IHttpRequestOptions,
	type PreSendAction,
} from 'n8n-workflow';

import { readChoice } from '../shared/parameters';
import { REQUIRED_FIELDS_BY_TYPE } from '../shared/required-fields';
import {
	ALLOWED_FIELDS_BY_TYPE,
	IMAGE_OPTION_TYPES,
	QUESTION_TYPE_OPTIONS,
} from './QuestionBuilder';
import {
	type BuilderOption,
	presentationFromEntry,
	QUESTION_SCORING_PARAMETERS,
	scoringFromEntry,
} from './QuestionScoring';
import { QUESTION_SETTINGS_PARAMETERS, questionSettingsFrom } from './QuestionSettings';

/* ------------------------------------------------------------------------- */
/*                     Question builder → API question object                */
/* ------------------------------------------------------------------------- */

/** Pull the labels out of a sortable label list (`{ entry: [{ label }] }`). */
function labelsOf(value: unknown): string[] {
	const entries = (value as IDataObject | undefined)?.entry;
	if (!Array.isArray(entries)) return [];
	return entries
		.map((entry) => String((entry as IDataObject).label ?? '').trim())
		.filter((label) => label.length > 0);
}

/**
 * The same list, as objects, when the entries carry a picture.
 *
 * A bare string is the shape the API takes for an option that is only a label,
 * and `labelsOf` keeps producing it for the eighteen types that have no
 * pictures — sending `{label}` objects everywhere would be a gratuitous change
 * to every other question. An image option cannot use it: there is nowhere in a
 * string to put the image.
 */
function optionsWithImagesOf(value: unknown): Array<{ label: string; image_url?: string }> {
	const entries = (value as IDataObject | undefined)?.entry;
	if (!Array.isArray(entries)) return [];
	return entries
		.map((entry) => {
			const record = entry as IDataObject;
			const label = String(record.label ?? '').trim();
			const imageUrl = String(record.imageUrl ?? '').trim();
			return imageUrl.length > 0 ? { label, image_url: imageUrl } : { label };
		})
		.filter((option) => option.label.length > 0);
}

/**
 * The answer option rows with their Correct toggle, for the quiz scoring.
 *
 * A toggle that is neither on nor off — an expression that produced text — is
 * refused rather than read for whether it looks set, the same discipline
 * `readToggle` keeps for the node's top-level switches.
 */
function builderOptionsOf(
	value: unknown,
	fail: (message: string, description?: string) => never,
): BuilderOption[] {
	const entries = (value as IDataObject | undefined)?.entry;
	if (!Array.isArray(entries)) return [];
	return entries
		.map((entry) => {
			const record = entry as IDataObject;
			const label = String(record.label ?? '').trim();
			if (record.correct !== undefined && typeof record.correct !== 'boolean') {
				fail(`the Correct toggle of answer option "${label}" is neither on nor off`);
			}
			const imageUrl = String(record.imageUrl ?? '').trim();
			return { label, correct: record.correct === true, ...(imageUrl ? { imageUrl } : {}) };
		})
		.filter((option) => option.label.length > 0);
}

/**
 * Turn one builder entry into the question object the API expects.
 *
 * Filtering against `ALLOWED_FIELDS_BY_TYPE` is the substance here, not a
 * nicety: the API rejects a question carrying a field its type does not support
 * (`QUESTION_UNSUPPORTED_FIELDS`), and the form always renders *some* defaults —
 * a `max` of 5 exists on every entry whether or not the chosen type takes one.
 * Sending the form's raw values would fail for most types.
 */

/**
 * How each list field is checked. The two-option minimum is stricter than the
 * API, which only demands the key be present: a closed-choice question with one
 * option is a bug in the workflow, not a survey.
 */
const LIST_RULES: Record<string, { min: number; message: string; hint?: string }> = {
	options: {
		min: 2,
		message: 'needs at least two answer options',
		hint: 'Add them under "Answer Options", one entry per choice.',
	},
	matrix_rows: { min: 1, message: 'needs at least one row' },
	matrix_columns: { min: 1, message: 'needs at least one column' },
};

const TEXT_RATING_HINT = 'Text ratings use columns as their rating labels.';

export function questionEntryToApi(
	this: IExecuteSingleFunctions,
	entry: IDataObject,
	index: number,
	surveyMode?: string,
): IDataObject {
	const type = String(entry.type ?? '');
	const allowed = ALLOWED_FIELDS_BY_TYPE[type];
	if (allowed === undefined) {
		throw new NodeOperationError(this.getNode(), 'Unknown question type', {
			message: `Question ${index + 1} has the unknown type "${type}"`,
		});
	}

	const label = QUESTION_TYPE_OPTIONS.find((option) => option.value === type)?.name ?? type;
	const fail = (message: string, description?: string): never => {
		throw new NodeOperationError(this.getNode(), 'Incomplete question', {
			message: `Question ${index + 1} (${label}): ${message}`,
			description,
		});
	};

	const text = String(entry.question ?? '').trim();
	if (text.length === 0 && type !== 'content') {
		fail('needs question text');
	}

	// Everything the form could carry, keyed by the API's own field names. The
	// allowlist below decides what survives.
	// A subtitle without `showSubtitle` is stored but never rendered — the survey
	// templates gate the line on that flag — so the two always travel together.
	const subtitle = String(entry.subtitle ?? '').trim() || undefined;

	const candidate: IDataObject = {
		question: text,
		subtitle,
		show_subtitle: subtitle === undefined ? undefined : true,
		required: entry.required === true ? true : undefined,
		options: IMAGE_OPTION_TYPES.includes(String(entry.type) as (typeof IMAGE_OPTION_TYPES)[number])
			? optionsWithImagesOf(entry.options)
			: labelsOf(entry.options),
		matrix_rows: labelsOf(entry.matrixRows),
		matrix_columns: labelsOf(entry.matrixColumns),
		allow_other: entry.allowOther === true ? true : undefined,
		randomize_options: entry.randomizeOptions === true ? true : undefined,
		randomize_rows: entry.randomizeRows === true ? true : undefined,
		// Read only under "Limit Number of Selections", which shows them.
		min_selections:
			entry.limitSelections === true && Number(entry.minSelections) > 0
				? Number(entry.minSelections)
				: undefined,
		max_selections:
			entry.limitSelections === true && Number(entry.maxSelections) > 0
				? Number(entry.maxSelections)
				: undefined,
		max: Number(entry.max) > 0 ? Number(entry.max) : undefined,
		// `min` is deliberately never sent. The API assigns the lower bound itself
		// and rejects the key outright ("min is assigned by the server and must
		// not be sent" — server/_shared/question-schema.ts), so passing the 1 it
		// would have used anyway is not harmless: it fails the whole create.
		content: String(entry.content ?? '').trim() || undefined,
		privacy_checkbox_label: String(entry.privacyCheckboxLabel ?? '').trim() || undefined,
		// File types, availability and the other settings of the file and
		// appointment types, already under their API names.
		...questionSettingsFrom(entry, fail, type),
	};

	const scaleLabels = (entry.scaleLabels ?? {}) as IDataObject;
	const scaleMin = String(scaleLabels.min ?? '').trim();
	const scaleMax = String(scaleLabels.max ?? '').trim();
	if (scaleMin.length > 0 || scaleMax.length > 0) {
		candidate.scale_labels = {
			...(scaleMin.length > 0 ? { min: scaleMin } : {}),
			...(scaleMax.length > 0 ? { max: scaleMax } : {}),
		};
	}

	for (const field of REQUIRED_FIELDS_BY_TYPE[type] ?? []) {
		if (field === 'content') {
			if (candidate.content === undefined) {
				fail(
					'needs content text',
					type === 'privacy'
						? 'Put the consent text in "Content" — it is what the respondent agrees to.'
						: undefined,
				);
			}
			continue;
		}

		const rule = LIST_RULES[field];
		if (((candidate[field] as string[]) ?? []).length < rule.min) {
			fail(rule.message, type === 'text-rating' ? TEXT_RATING_HINT : rule.hint);
		}
	}

	// Quiz scoring may rewrite the option list: a correct option needs a `ref`
	// for `correct_option_ids` to name it, because no option has an ID yet.
	const scored = scoringFromEntry(
		entry,
		type,
		builderOptionsOf(entry.options, fail),
		fail,
		surveyMode,
	);
	if (scored.options !== undefined) candidate.options = scored.options;
	candidate.scoring = scored.scoring;
	candidate.presentation = presentationFromEntry(entry, type);

	// `Minimum Selections` and `Required` are two independent form controls whose
	// values are not independent at all. `survey-validation.ts` promotes a
	// checkbox with `minSelections >= 1` to required whenever it is visible \u2014 an
	// empty answer can never satisfy the minimum, so there is nothing else it
	// could mean \u2014 and a respondent who skips it is answered
	// `400 VALIDATION_REQUIRED`. A survey built with the minimum set and Required
	// off therefore ships a question nobody can skip while every surface that
	// reports `is_required` says they can.
	//
	// Refused rather than merely described, and it costs nothing to refuse:
	// `required: true` with a minimum and `required: false` with a minimum produce
	// the *identical* survey, because the validator promotes either one. No survey
	// becomes unreachable \u2014 the author simply has to say which of the two things
	// they meant. The builder is also the only surface in the package that sees
	// both values at once, and the one an AI agent fills in field by field, where
	// a description would go unread.
	//
	// The JSON question paths are deliberately not guarded the same way: a
	// `question_operations` patch may set `minSelections` on a question that is
	// already required, and the node cannot see the question it is patching.
	if (
		candidate.min_selections !== undefined &&
		candidate.required !== true &&
		(type === 'multiple-choice' || type === 'image-multiple-choice')
	) {
		fail(
			`"Minimum Selections" is ${String(candidate.min_selections)}, which makes the question mandatory, but "Required" is off`,
			'A respondent who skips a question with a minimum is refused with "please give a valid answer", so the two settings contradict each other. Switch "Required" on if the question is mandatory \u2014 the survey is then exactly the same one \u2014 or set "Minimum Selections" back to 0 if it is not.',
		);
	}

	const question: IDataObject = { type };
	for (const field of allowed) {
		const value = candidate[field];
		if (value === undefined) continue;
		if (Array.isArray(value) && value.length === 0) continue;
		question[field] = value;
	}

	return question;
}

/**
 * Read the `Questions (JSON)` field into the question array.
 *
 * Accepts both shapes the field can hold: the JSON text a person types, and the
 * array an expression such as `={{ $json.questions }}` hands over already
 * parsed. Everything that is neither — a blank field, an expression that
 * resolved to nothing, a scalar, an empty list — fails the item here rather
 * than creating a survey that has no questions in it.
 */
function questionsFromJson(this: IExecuteSingleFunctions): unknown {
	const raw = this.getNodeParameter('questions', '') as unknown;

	const noQuestions = (): NodeOperationError =>
		new NodeOperationError(this.getNode(), 'No questions', {
			message: 'A survey needs at least one question',
			description:
				'"Questions (JSON)" is empty, or its expression resolved to nothing — `null`, `undefined` or an empty list. Send a non-empty array of question objects, or switch Questions to "Builder" to fill the form instead.',
		});

	let parsed: unknown = raw;

	if (raw === undefined || raw === null) {
		throw noQuestions();
	}

	if (typeof raw === 'string') {
		const trimmed = raw.trim();
		if (trimmed.length === 0) {
			throw noQuestions();
		}

		try {
			parsed = JSON.parse(trimmed);
		} catch (error) {
			throw new NodeOperationError(this.getNode(), error as Error, {
				message: 'The "Questions" parameter must contain valid JSON',
				description: 'Switch Questions to "Builder" to fill the form instead.',
			});
		}
	}

	if (!Array.isArray(parsed)) {
		throw new NodeOperationError(this.getNode(), 'Questions is not a list', {
			message: 'The "Questions" parameter must be an array of question objects',
			description:
				'A single question still travels in a list, as `[{ "type": "text", "question": "…" }]`. Switch Questions to "Builder" to fill the form instead.',
		});
	}

	if (parsed.length === 0) {
		throw noQuestions();
	}

	return parsed;
}

/**
 * Put the `questions` array of `survey:create` on the body, from whichever
 * input the node is set to.
 *
 * Both branches live in one preSend rather than one per field, so the outcome
 * never depends on which of two hidden properties n8n happens to route.
 *
 * Neither input may end up sending nothing. `POST /surveys` accepts a create
 * without a `questions` key and answers 200, so a JSON field whose expression
 * resolved to `undefined` used to produce a real, empty survey behind a green
 * node — while the builder branch refused the same thing outright. Both
 * branches now hold the node's own position: a survey needs a question.
 */
/**
 * The parameter names one question form carries, as the Update builder's
 * Questions rows hand them over.
 *
 * Listed rather than derived from `questionEntryFields`, because those are UI
 * objects and two of them are called `max` — the star-rating one and the scale
 * one, split apart because their ceilings differ. A name read twice is
 * harmless; a name silently dropped is not.
 */
const QUESTION_ENTRY_PARAMETERS = [
	'type',
	'question',
	'required',
	'subtitle',
	'options',
	'matrixRows',
	'matrixColumns',
	'max',
	'scaleLabels',
	'content',
	'privacyCheckboxLabel',
	'allowOther',
	'randomizeOptions',
	'randomizeRows',
	'limitSelections',
	'minSelections',
	'maxSelections',
	...QUESTION_SETTINGS_PARAMETERS,
	...QUESTION_SCORING_PARAMETERS,
];

/**
 * Gather the question form when its fields are read as top-level parameters —
 * which is how `rowContext` in `UpdateBuilder.ts` presents one Update-builder
 * row. `survey:create`'s builder reads the same fields inside a
 * `fixedCollection` row instead. Both hand the result to `questionEntryToApi`,
 * so a question means the same thing either way and only one place has to
 * change when a type gains a field.
 *
 * Every read carries a fallback, and that is the whole subtlety of this
 * function. n8n does not hand a `preSend` the parameters as stored: `Workflow`'s
 * constructor rewrites them through `NodeHelpers.getNodeParameters` with
 * `returnNoneDisplayed: false`, which **deletes** every parameter the current
 * form does not display. A `single-choice` question therefore has no
 * `matrixRows` at all — not a `matrixRows` holding its default — and
 * `getNodeParameter` throws `Could not get parameter` for a name that is gone
 * unless something is passed. Without the fallback every run of this operation
 * failed, whatever the type.
 *
 * `null` rather than `undefined` because the two are not alike here: an
 * `undefined` fallback is indistinguishable from passing none. A key left off
 * the entry is what a builder row produces for a field its type does not show,
 * so absent stays absent, and `ALLOWED_FIELDS_BY_TYPE` inside
 * `questionEntryToApi` drops anything the type has no use for regardless.
 */
export function questionEntryFromParameters(this: IExecuteSingleFunctions): IDataObject {
	const entry: IDataObject = {};
	for (const name of QUESTION_ENTRY_PARAMETERS) {
		const value = this.getNodeParameter(name, null);
		if (value !== null) entry[name] = value as IDataObject[string];
	}
	return entry;
}

export const buildQuestionsIntoBody: PreSendAction = async function (
	this: IExecuteSingleFunctions,
	requestOptions: IHttpRequestOptions,
): Promise<IHttpRequestOptions> {
	const withQuestions = (questions: unknown): IHttpRequestOptions => {
		requestOptions.body = {
			...((requestOptions.body as IDataObject) ?? {}),
			questions,
		};
		return requestOptions;
	};

	if (
		readChoice(this, 'questionInput', 'Questions', ['builder', 'json'] as const, 'builder') ===
		'json'
	) {
		return withQuestions(questionsFromJson.call(this));
	}

	const raw = this.getNodeParameter('questionsBuilder', {}) as IDataObject;
	const entries = Array.isArray(raw.question) ? (raw.question as IDataObject[]) : [];

	if (entries.length === 0) {
		throw new NodeOperationError(this.getNode(), 'No questions', {
			message: 'A survey needs at least one question',
			description: 'Add one with the "Add Question" button, or switch Questions to JSON.',
		});
	}

	const surveyMode = readChoice(
		this,
		'additionalFields.settings.mode.surveyMode',
		'Survey Mode',
		['', 'survey', 'quiz', 'live'] as const,
		'',
	);
	// No mode means survey for builder scoring; the request leaves the mode out.
	return withQuestions(
		entries.map((entry, index) => questionEntryToApi.call(this, entry, index, surveyMode || 'survey')),
	);
};
