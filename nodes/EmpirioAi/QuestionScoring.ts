// Quiz scoring and result display of a question, as typed builder fields: the form fields, and the
// code that turns them into the API's `scoring` and `presentation` objects.
import {
	NodeOperationError,
	type IDataObject,
	type IExecuteSingleFunctions,
	type INodeProperties,
} from 'n8n-workflow';

import { describeValue } from '../shared/parameters';
import { correctOrderField, readCorrectOrder } from './QuestionRanking';

/** Every type a quiz can score, as `SCORING_QUESTION_TYPES` on the platform lists them. */
export const SCORING_TYPES = [
	'single-choice',
	'multiple-choice',
	'dropdown',
	'image-single-choice',
	'image-multiple-choice',
	'yes-no',
	'number',
	'ranking',
];

/** The scorable types whose solution is a set of answer options. */
export const CHOICE_SCORING_TYPES = [
	'single-choice',
	'multiple-choice',
	'dropdown',
	'image-single-choice',
	'image-multiple-choice',
];

/** Of those, the ones that take exactly one correct option. */
const SINGLE_ANSWER_TYPES = ['single-choice', 'dropdown', 'image-single-choice'];

/**
 * Types whose results the presentation draws as a chart. The API's contract
 * names choice, rating, scale, NPS, yes-no and ranking questions.
 */
export const CHART_TYPES = [
	'single-choice',
	'multiple-choice',
	'dropdown',
	'image-single-choice',
	'image-multiple-choice',
	'rating',
	'scale',
	'nps',
	'yes-no',
	'ranking',
];

/** Types whose results the presentation shows as a word cloud or as answer cards. */
export const TEXT_DISPLAY_TYPES = ['text', 'text-long'];

const scored = { scoreQuestion: [true] };

/**
 * The scoring and display fields of one question form.
 *
 * They sit flat in the question entry, next to `type`, because that is the one
 * level where n8n can show a field for some types only (see the comments in
 * `QuestionBuilder.ts`). The per-option Correct toggle cannot: it lives one
 * level down, inside the answer option rows, and is checked in
 * {@link scoringFromEntry} instead.
 */
export const questionScoringFields: INodeProperties[] = [
	{
		displayName: 'Score This Question',
		name: 'scoreQuestion',
		type: 'boolean',
		default: false,
		displayOptions: { show: { type: SCORING_TYPES.filter(type => type !== 'ranking') } },
		description:
			'Whether a quiz scores this question. Quizzes only: on Survey → Create the scoring fields and the Correct toggles are sent only with Settings → Mode → Survey Mode set to Quiz. A question added to an existing survey keeps its scoring, which counts while the survey is a quiz. For a choice question, switch on Correct in the answer options that are right.',
	},
	{
		displayName: 'Score This Question',
		name: 'scoreQuestion',
		type: 'boolean',
		default: true,
		displayOptions: { show: { type: ['ranking'] } },
		description: 'Whether a quiz scores this ranking. On by default with one point. Quizzes only: add every option to Correct Order in solution order before publishing. Turning this off keeps an existing solution but leaves the question unscored.',
	},
	{
		displayName: 'Points',
		name: 'points',
		type: 'number',
		default: 1,
		typeOptions: { minValue: 1, maxValue: 1000000, numberPrecision: 0 },
		displayOptions: { show: { type: SCORING_TYPES, ...scored } },
		description: 'Points for a correct answer',
	},
	{
		displayName: 'Correct Answer',
		name: 'correctBoolean',
		type: 'options',
		default: 'yes',
		options: [
			{ name: 'No', value: 'no' },
			{ name: 'Yes', value: 'yes' },
		],
		displayOptions: { show: { type: ['yes-no'], ...scored } },
		description: 'The answer that scores the points',
	},
	{ ...correctOrderField(), displayOptions: { show: { type: ['ranking'], ...scored } } },
	{
		displayName: 'Correct Minimum',
		name: 'correctMinimum',
		type: 'number',
		default: '',
		displayOptions: { show: { type: ['number'], ...scored } },
		description:
			'Lowest number that counts as correct. Set the same value as Correct Maximum for one exact answer.',
	},
	{
		displayName: 'Correct Maximum',
		name: 'correctMaximum',
		type: 'number',
		default: '',
		displayOptions: { show: { type: ['number'], ...scored } },
		description: 'Highest number that counts as correct',
	},
	{
		displayName: 'Explanation',
		name: 'explanation',
		type: 'string',
		typeOptions: { rows: 2 },
		default: '',
		displayOptions: { show: { type: SCORING_TYPES, ...scored } },
		description:
			'Why the answer is correct. Participants see it with the solution when the quiz shows solutions.',
	},
	{
		displayName: 'Chart Type',
		name: 'chartType',
		type: 'options',
		default: '',
		options: [
			{ name: 'Bar', value: 'bar' },
			{ name: 'Column', value: 'column' },
			{ name: 'Default', value: '' },
			{ name: 'Donut', value: 'donut' },
			{ name: 'Pie', value: 'pie' },
		],
		displayOptions: { show: { type: CHART_TYPES } },
		description: 'Live polls only, as in the web UI: how the presentation draws the answers. Shared results use it too.',
	},
	{
		displayName: 'Text Display',
		name: 'textDisplay',
		type: 'options',
		default: '',
		options: [
			{ name: 'Answer Cards', value: 'cards', description: 'Each answer as written' },
			{ name: 'Default', value: '' },
			{
				name: 'Word Cloud',
				value: 'cloud',
				description: 'The most frequent words, sized by count',
			},
		],
		displayOptions: { show: { type: TEXT_DISPLAY_TYPES } },
		description: 'Default for shared results and MCP; interactive presentation tabs choose their display locally',
	},
	{
		displayName: 'Enable Answer Voting',
		name: 'votingEnabled',
		type: 'boolean',
		default: false,
		displayOptions: { show: { type: TEXT_DISPLAY_TYPES } },
		description:
			'Whether participants can upvote or downvote text answers in the presentation. Live polls only.',
	},
];

/** The per-option toggle, shown on every answer option row. */
export const correctOptionField: INodeProperties = {
	displayName: 'Correct',
	name: 'correct',
	type: 'boolean',
	default: false,
	// No `displayOptions`, for the reason the Image URL field beside it gives:
	// this row sits in a fixedCollection nested in another one, and a condition
	// naming the question's `type` would drop the value instead of hiding the
	// field. Checked in `scoringFromEntry` instead.
	description:
		'Whether this option is a correct answer. Only for quiz questions with Score This Question on: Single Choice, Dropdown and Image Single Choice take exactly one, Multiple Choice and Image Multiple Choice one or more.',
};

/** The parameter names {@link questionScoringFields} adds to a question form. */
export const QUESTION_SCORING_PARAMETERS = [...new Set(questionScoringFields.map((field) => field.name))];

type Fail = (message: string, description?: string) => never;

function readNumber(value: unknown, name: string, fail: Fail): number {
	const number = typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
	if (typeof number !== 'number' || !Number.isFinite(number)) {
		fail(`"${name}" has to be a number, not ${describeValue(value)}`);
	}
	return number as number;
}

function readPoints(value: unknown, fail: Fail): number {
	const points = readNumber(value ?? 1, 'Points', fail);
	if (!Number.isInteger(points) || points < 1 || points > 1000000) {
		fail(`"Points" has to be a whole number from 1 to 1000000, not ${describeValue(value)}`);
	}
	return points;
}

function readYesNo(value: unknown, fail: Fail): boolean {
	if (value === 'yes' || value === true) return true;
	if (value === 'no' || value === false) return false;
	return fail(`"Correct Answer" has to be "Yes" or "No", not ${describeValue(value)}`);
}

function readRange(minimum: unknown, maximum: unknown, fail: Fail): IDataObject {
	const min = readNumber(minimum, 'Correct Minimum', fail);
	const max = readNumber(maximum, 'Correct Maximum', fail);
	if (min > max) fail(`"Correct Minimum" (${min}) is above "Correct Maximum" (${max})`);
	return { min, max };
}

/** One answer option row of the builder, as the transformer needs it. */
export interface BuilderOption {
	label: string;
	imageUrl?: string;
	correct: boolean;
}

/**
 * The scoring object of a question built in the form, and the option list to
 * send with it.
 *
 * At create time no option has an ID yet, so a correct option is named with a
 * `ref` (`option-2` for the second option) and `correct_option_ids` lists those
 * refs, which is how the API takes a solution for options created in the same
 * request. Options that are not correct keep the plain shape they always had.
 *
 * Refused before the request, by name:
 * - a Correct toggle on a type without a choice-set solution (including Ranking),
 * - a Correct toggle while Score This Question is off,
 * - no correct option, or several on a single-answer type.
 *
 * Create supplies the survey mode. The web UI shows scoring only for a quiz,
 * so in another mode none of it is read or sent. Adding a question to an
 * existing survey has no mode, and sends what the form says.
 */
export function scoringFromEntry(
	entry: IDataObject,
	type: string,
	options: BuilderOption[],
	fail: Fail,
	surveyMode?: string,
): { scoring?: IDataObject; options?: Array<string | IDataObject> } {
	if (surveyMode !== undefined && surveyMode !== 'quiz') return {};
	const marked = options.filter((option) => option.correct);
	const scoreQuestion = (entry.scoreQuestion === true || (entry.scoreQuestion === undefined && type === 'ranking')) && SCORING_TYPES.includes(type);

	if (marked.length > 0 && !CHOICE_SCORING_TYPES.includes(type)) {
		fail(
			`answer option "${marked[0].label}" is marked Correct, but this question type cannot be scored by Correct toggles`,
			'A quiz scores Single Choice, Multiple Choice, Dropdown and the two image choice types by their answer options. Switch the Correct toggles off.',
		);
	}
	if (marked.length > 0 && !scoreQuestion) {
		fail(
			`answer option "${marked[0].label}" is marked Correct, but Score This Question is off`,
			'Turn on Score This Question to make this a quiz question, or switch the Correct toggles off.',
		);
	}
	// An explicit unscored choice travels: a quiz would otherwise score the question.
	if (!scoreQuestion)
		return entry.scoreQuestion === false && SCORING_TYPES.includes(type) ? { scoring: { enabled: false } } : {};

	const scoring: IDataObject = { enabled: true, points: readPoints(entry.points, fail) };
	const explanation = String(entry.explanation ?? '').trim();
	if (explanation.length > 0) scoring.explanation = explanation;

	if (type === 'yes-no') {
		scoring.correct_boolean = readYesNo(entry.correctBoolean ?? 'yes', fail);
		return { scoring };
	}
	if (type === 'number') {
		scoring.numeric_range = readRange(entry.correctMinimum, entry.correctMaximum, fail);
		return { scoring };
	}
	if (type === 'ranking') {
		const order = readCorrectOrder(entry.correctOrder, fail);
		if (!order.length) return { scoring };
		const withRefs = options.map((option, index) => ({ label: option.label, ref: `option-${index + 1}` }));
		const refs = order.map(value => {
			const byRef = withRefs.find(option => option.ref === value);
			if (byRef) return byRef.ref;
			const matches = withRefs.filter(option => option.label.trim() === value);
			if (matches.length !== 1) return fail(`Correct Order names an unknown or ambiguous option "${value}"`);
			return matches[0].ref;
		});
		if (refs.length !== options.length || new Set(refs).size !== options.length)
			fail('Correct Order must contain every option exactly once');
		scoring.correct_order = refs;
		return { scoring, options: withRefs };
	}

	if (marked.length === 0) {
		fail(
			'Score This Question is on, but no answer option is marked Correct',
			'Switch on Correct in the answer options that are right.',
		);
	}
	if (SINGLE_ANSWER_TYPES.includes(type) && marked.length > 1) {
		fail(
			`${marked.length} answer options are marked Correct, but this question takes exactly one answer`,
			'Leave Correct on for one option only, or use Multiple Choice if several answers are right.',
		);
	}

	const refs: string[] = [];
	const withRefs = options.map((option, index) => {
		const base: IDataObject = { label: option.label };
		if (option.imageUrl) base.image_url = option.imageUrl;
		if (!option.correct) return option.imageUrl ? base : option.label;
		const ref = `option-${index + 1}`;
		refs.push(ref);
		return { ...base, ref };
	});
	scoring.correct_option_ids = refs;
	return { scoring, options: withRefs };
}

/** The presentation object of a question built in the form, if any field asks for one. */
export function presentationFromEntry(entry: IDataObject, type: string): IDataObject | undefined {
	const presentation: IDataObject = {};
	const chart = String(entry.chartType ?? '').trim();
	if (chart && CHART_TYPES.includes(type)) presentation.chart_type = chart;
	if (TEXT_DISPLAY_TYPES.includes(type)) {
		const display = String(entry.textDisplay ?? '').trim();
		if (display) presentation.text_display = display;
		if (typeof entry.votingEnabled === 'boolean') presentation.voting_enabled = entry.votingEnabled;
	}
	return Object.keys(presentation).length > 0 ? presentation : undefined;
}

/**
 * The partial `scoring` and `presentation` patches of Update → Update
 * Question, from the fields the author added. Each key is sent only when its
 * field was added, and the API merges it into what is stored.
 *
 * `correctOptionIds` is the row's Correct Answers dropdown: option IDs of the
 * question being changed.
 */
export function scoringPatchFromFields(
	context: IExecuteSingleFunctions,
	fields: IDataObject,
	correctOptionIds: unknown,
	correctOrder?: unknown,
): { scoring?: IDataObject; presentation?: IDataObject } {
	const fail: Fail = (message, description) => {
		throw new NodeOperationError(context.getNode(), 'Invalid quiz setting', {
			message,
			description,
		});
	};
	const scoring: IDataObject = {};

	if (fields.scoreQuestion !== undefined) {
		if (typeof fields.scoreQuestion !== 'boolean') {
			fail(`"Score This Question" has to be on or off, not ${describeValue(fields.scoreQuestion)}`);
		}
		scoring.enabled = fields.scoreQuestion;
	}
	if (fields.points !== undefined) scoring.points = readPoints(fields.points, fail);
	if (typeof fields.explanation === 'string' && fields.explanation.trim()) {
		scoring.explanation = fields.explanation.trim();
	}
	if (fields.correctBoolean !== undefined) {
		scoring.correct_boolean = readYesNo(fields.correctBoolean, fail);
	}
	const hasMinimum = fields.correctMinimum !== undefined;
	const hasMaximum = fields.correctMaximum !== undefined;
	if (hasMinimum !== hasMaximum) {
		fail(
			'Add both "Correct Minimum" and "Correct Maximum"',
			'The correct answer of a number question is a range, and both ends are sent together. Use the same value twice for one exact answer.',
		);
	}
	if (hasMinimum && hasMaximum) {
		scoring.numeric_range = readRange(fields.correctMinimum, fields.correctMaximum, fail);
	}

	const ids = Array.isArray(correctOptionIds)
		? correctOptionIds
		: typeof correctOptionIds === 'string' && correctOptionIds.trim()
			? correctOptionIds.split(',')
			: [];
	const cleaned = ids.map((id) => String(id ?? '').trim()).filter((id) => id.length > 0);
	if (cleaned.length > 0) scoring.correct_option_ids = [...new Set(cleaned)];
	const order = readCorrectOrder(correctOrder, fail);
	if (order.length > 0) scoring.correct_order = order;

	const presentation: IDataObject = {};
	if (typeof fields.chartType === 'string' && fields.chartType) {
		presentation.chart_type = fields.chartType;
	}
	if (typeof fields.textDisplay === 'string' && fields.textDisplay) {
		presentation.text_display = fields.textDisplay;
	}
	if (typeof fields.votingEnabled === 'boolean') presentation.voting_enabled = fields.votingEnabled;

	return {
		...(Object.keys(scoring).length > 0 ? { scoring } : {}),
		...(Object.keys(presentation).length > 0 ? { presentation } : {}),
	};
}

/**
 * The scoring and display fields of Update → Update Question.
 *
 * A collection lists every field whatever the question's type, because the
 * form cannot see the stored question, so each description names the types it
 * applies to and the API refuses a field that does not fit. Default and empty
 * choices are left out: an added field is always sent. In the question settings
 * dialog's order: the quiz's scoring, then the live poll's display.
 */
export const questionScoringUpdateFields: INodeProperties[] = [
	{
		displayName: 'Score This Question',
		name: 'scoreQuestion',
		type: 'boolean',
		default: true,
		description:
			'Whether a quiz scores this question. Turning it off keeps the solution but leaves the question unscored. Quizzes only; for choice, dropdown, yes/no, number and ranking questions.',
	},
	{
		displayName: 'Points',
		name: 'points',
		type: 'number',
		default: 1,
		typeOptions: { minValue: 1, maxValue: 1000000, numberPrecision: 0 },
		description: 'Points for a correct answer. For scorable questions.',
	},
	{
		displayName: 'Correct Answer (Yes/No)',
		name: 'correctBoolean',
		type: 'options',
		default: 'yes',
		options: [
			{ name: 'No', value: 'no' },
			{ name: 'Yes', value: 'yes' },
		],
		description: 'The answer that scores the points. For yes/no questions.',
	},
	{
		displayName: 'Correct Minimum',
		name: 'correctMinimum',
		type: 'number',
		default: '',
		description:
			'Lowest number that counts as correct. For number questions, together with Correct Maximum. The same value twice means one exact answer.',
	},
	{
		displayName: 'Correct Maximum',
		name: 'correctMaximum',
		type: 'number',
		default: '',
		description:
			'Highest number that counts as correct. For number questions, together with Correct Minimum.',
	},
	{
		displayName: 'Explanation',
		name: 'explanation',
		type: 'string',
		typeOptions: { rows: 2 },
		default: '',
		description:
			'Why the answer is correct. Participants see it with the solution when the quiz shows solutions.',
	},
	{
		displayName: 'Enable Answer Voting',
		name: 'votingEnabled',
		type: 'boolean',
		default: false,
		description: 'Whether participants can upvote or downvote text answers in the presentation. Live polls only; for text and long text questions.',
	},
	{
		displayName: 'Chart Type',
		name: 'chartType',
		type: 'options',
		default: 'bar',
		options: [
			{ name: 'Bar', value: 'bar' },
			{ name: 'Column', value: 'column' },
			{ name: 'Donut', value: 'donut' },
			{ name: 'Pie', value: 'pie' },
		],
		description:
			'Live polls only, as in the web UI: how the presentation draws the answers, which shared results use too. For choice, dropdown, rating, scale, NPS, yes/no and ranking questions.',
	},
	{
		displayName: 'Text Display',
		name: 'textDisplay',
		type: 'options',
		default: 'cloud',
		options: [
			{ name: 'Answer Cards', value: 'cards', description: 'Each answer as written' },
			{
				name: 'Word Cloud',
				value: 'cloud',
				description: 'The most frequent words, sized by count',
			},
		],
		description:
			'Default for shared results and MCP; interactive presentation tabs choose their display locally. For text and long text questions.',
	},
];
