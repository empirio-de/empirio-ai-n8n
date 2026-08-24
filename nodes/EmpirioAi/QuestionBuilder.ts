import type { INodeProperties } from 'n8n-workflow';

/**
 * The clickable question form, and the type rules both it and the transformer
 * obey.
 *
 * Why this exists: the REST API accepts a *different set of fields per question
 * type* and answers a 400 (`QUESTION_UNSUPPORTED_FIELDS`) for anything outside
 * it — `scaleLabels` on a rating, `min` on thumbs, `allowOther` on a ranking.
 * Typed into a JSON field those rules are invisible; expressed as a form they
 * cannot be broken. That is the point of the builder, more than the convenience.
 *
 * The field lists below mirror `QUESTION_ALLOWED_FIELDS_BY_TYPE` in
 * supabase/functions/_shared/question-types.ts. They are exported so
 * GenericFunctions can filter against the same source rather than a second copy
 * that drifts.
 */

/** Types that carry a list of answer options. */
export const OPTION_TYPES = ['multiple-choice', 'dropdown', 'single-choice', 'ranking'] as const;

/** Option types that additionally allow a free-text "other" choice. */
export const ALLOW_OTHER_TYPES = ['multiple-choice', 'dropdown', 'single-choice'] as const;

/** Types with a numeric upper bound. `min` is always 1 and never asked for. */
export const BOUNDED_TYPES = ['rating', 'scale', 'thumbs'] as const;

/** Types where `min` is supported — thumbs takes only a maximum. */

/**
 * Fields the API accepts per type, beyond `type` itself. Anything a form entry
 * carries that is not listed here is dropped before the request goes out.
 */
export const ALLOWED_FIELDS_BY_TYPE: Record<string, readonly string[]> = {
	'multiple-choice': ['question', 'subtitle', 'showSubtitle', 'required', 'options', 'randomizeOptions', 'allowOther', 'minSelections', 'maxSelections'],
	'content': ['question', 'content'],
	'date': ['question', 'subtitle', 'showSubtitle', 'required'],
	'dropdown': ['question', 'subtitle', 'showSubtitle', 'required', 'options', 'randomizeOptions', 'allowOther'],
	'email': ['question', 'subtitle', 'showSubtitle', 'required'],
	'matrix': ['question', 'subtitle', 'showSubtitle', 'required', 'matrixRows', 'matrixColumns', 'randomizeRows'],
	'single-choice': ['question', 'subtitle', 'showSubtitle', 'required', 'options', 'randomizeOptions', 'allowOther'],
	'nps': ['question', 'subtitle', 'showSubtitle', 'required'],
	'number': ['question', 'subtitle', 'showSubtitle', 'required'],
	'phone': ['question', 'subtitle', 'showSubtitle', 'required'],
	'privacy': ['question', 'required', 'content', 'privacyCheckboxLabel'],
	'ranking': ['question', 'subtitle', 'showSubtitle', 'required', 'options', 'randomizeOptions'],
	'rating': ['question', 'subtitle', 'showSubtitle', 'required', 'min', 'max'],
	'scale': ['question', 'subtitle', 'showSubtitle', 'required', 'min', 'max', 'scaleLabels'],
	'text': ['question', 'subtitle', 'showSubtitle', 'required'],
	'text-long': ['question', 'subtitle', 'showSubtitle', 'required'],
	'text-rating': ['question', 'subtitle', 'showSubtitle', 'required', 'matrixColumns'],
	'thumbs': ['question', 'subtitle', 'showSubtitle', 'required', 'max'],
	'yes-no': ['question', 'subtitle', 'showSubtitle', 'required'],
};

/**
 * Type names and descriptions taken verbatim from the empirio.ai editor's own
 * question picker (`src/lib/i18n/locales/en-US.ts`, key `questionTypes`), only
 * re-cased to the Title Case n8n uses for option names.
 *
 * Verbatim on purpose: a respondent-facing product and its automation node
 * disagreeing about what a question type is called is exactly what the n8n UX
 * guidelines warn against ("use the terminology used in the UI, rather than
 * that used in the APIs"). Label and value now agree — `single-choice` takes one
 * answer, `multiple-choice` takes several — but that is recent: the values used
 * to be exactly reversed, which is what made this list worth guarding.
 *
 * If the editor renames a type, this list follows it, not the other way round.
 */
export const QUESTION_TYPE_OPTIONS = [
	{ name: 'Content', value: 'content', description: 'Add text, headings, images' },
	{ name: 'Date', value: 'date', description: 'Pick a date' },
	{ name: 'Dropdown', value: 'dropdown', description: 'Select from a dropdown' },
	{ name: 'Email', value: 'email', description: 'Collect email addresses' },
	{ name: 'Long Text', value: 'text-long', description: 'Multi-line text area' },
	{ name: 'Matrix', value: 'matrix', description: 'Multiple questions in a grid' },
	{ name: 'Multiple Choice', value: 'multiple-choice', description: 'Choose multiple options' },
	{ name: 'Number', value: 'number', description: 'Numeric answers only' },
	{ name: 'Number Rating', value: 'scale', description: 'Rate with numbers' },
	{ name: 'NPS', value: 'nps', description: 'Recommend score from 0–10' },
	{ name: 'Phone', value: 'phone', description: 'Collect phone numbers' },
	{ name: 'Privacy Policy', value: 'privacy', description: 'Require consent to continue' },
	{ name: 'Ranking', value: 'ranking', description: 'Sort options via drag & drop' },
	{ name: 'Short Text', value: 'text', description: 'Single line answer' },
	{ name: 'Single Choice', value: 'single-choice', description: 'Choose one option' },
	{ name: 'Star Rating', value: 'rating', description: 'Rate with stars' },
	{ name: 'Text Rating', value: 'text-rating', description: 'Rate with text columns' },
	{ name: 'Thumbs', value: 'thumbs', description: 'Thumbs up or down' },
	{ name: 'Yes / No', value: 'yes-no', description: 'Binary choice question' },
];

/** A sortable list of labels, used for answer options, matrix rows and columns. */
function labelList(
	name: string,
	displayName: string,
	placeholder: string,
	description: string,
	showForTypes: readonly string[],
): INodeProperties {
	return {
		displayName,
		name,
		type: 'fixedCollection',
		typeOptions: { multipleValues: true, sortable: true },
		placeholder,
		default: {},
		displayOptions: { show: { type: [...showForTypes] } },
		description,
		options: [
			{
				name: 'entry',
				displayName: 'Entry',
				values: [
					{
						displayName: 'Label',
						name: 'label',
						type: 'string',
						default: '',
						description: 'Text shown to the respondent (max 200 characters)',
					},
				],
			},
		],
	};
}

/**
 * The fields of a single question entry.
 *
 * Reused verbatim by `survey:create` and by the `add`/`update` question
 * operations of `survey:update`, because the API takes the same question object
 * in both places.
 */
export const questionEntryFields: INodeProperties[] = [
	{
		displayName: 'Type',
		name: 'type',
		type: 'options',
		options: QUESTION_TYPE_OPTIONS,
		default: 'single-choice',
		description: 'The kind of answer this question collects',
	},
	{
		displayName: 'Question',
		name: 'question',
		type: 'string',
		default: '',
		placeholder: 'e.g. How satisfied are you with our support?',
		description: 'The question text shown to the respondent',
	},
	{
		displayName: 'Required',
		name: 'required',
		type: 'boolean',
		default: false,
		displayOptions: { hide: { type: ['content'] } },
		description: 'Whether the respondent must answer before continuing',
	},
	labelList(
		'answerOptions',
		'Answer Options',
		'Add Option',
		'The options a respondent can choose from. Choice questions need at least two.',
		OPTION_TYPES,
	),
	labelList('matrixRows', 'Rows', 'Add Row', 'One row per statement being rated', ['matrix']),
	labelList(
		'matrixColumns',
		'Columns',
		'Add Column',
		'The rating scale shown as columns',
		['matrix', 'text-rating'],
	),
	// Split in two because the ceilings differ: a star rating capped at 15 passes
	// the shared schema and is then silently clamped to 10 server-side, which
	// looks like the node losing the value.
	{
		displayName: 'Maximum',
		name: 'max',
		type: 'number',
		default: 5,
		typeOptions: { minValue: 2, maxValue: 10 },
		displayOptions: { show: { type: ['rating', 'thumbs'] } },
		description: 'Highest value on the scale, between 2 and 10',
	},
	{
		displayName: 'Maximum',
		name: 'max',
		type: 'number',
		default: 10,
		typeOptions: { minValue: 2, maxValue: 20 },
		displayOptions: { show: { type: ['scale'] } },
		description: 'Highest value on the scale, between 2 and 20',
	},
	{
		displayName: 'Lowest Label',
		name: 'scaleLabelMin',
		type: 'string',
		default: '',
		displayOptions: { show: { type: ['scale'] } },
		placeholder: 'e.g. Not at all',
		description: 'Caption shown under the lowest value',
	},
	{
		displayName: 'Highest Label',
		name: 'scaleLabelMax',
		type: 'string',
		default: '',
		displayOptions: { show: { type: ['scale'] } },
		placeholder: 'e.g. Completely',
		description: 'Caption shown under the highest value',
	},
	{
		displayName: 'Content',
		name: 'content',
		type: 'string',
		typeOptions: { rows: 4 },
		default: '',
		displayOptions: { show: { type: ['content', 'privacy'] } },
		description: 'The text block shown to the respondent',
	},
	{
		displayName: 'Consent Label',
		name: 'privacyCheckboxLabel',
		type: 'string',
		default: '',
		displayOptions: { show: { type: ['privacy'] } },
		placeholder: 'e.g. I have read the privacy policy',
		description: 'Label of the checkbox the respondent has to tick',
	},
	// The remaining fields sit directly in the entry rather than in a nested
	// `collection`: a collection's `displayOptions` cannot address a sibling of
	// the surrounding fixedCollection entry, and n8n's own Form node keeps all
	// its type-dependent fields flat for the same reason.
	{
		displayName: 'Subtitle',
		name: 'subtitle',
		type: 'string',
		default: '',
		displayOptions: { hide: { type: ['content', 'privacy'] } },
		description: 'Explanatory line shown under the question',
	},
	{
		displayName: 'Allow Other',
		name: 'allowOther',
		type: 'boolean',
		default: false,
		displayOptions: { show: { type: [...ALLOW_OTHER_TYPES] } },
		description: 'Whether respondents can enter their own answer instead of choosing one',
	},
	{
		displayName: 'Randomize Options',
		name: 'randomizeOptions',
		type: 'boolean',
		default: false,
		displayOptions: { show: { type: [...OPTION_TYPES] } },
		description: 'Whether to shuffle the options for every respondent',
	},
	{
		displayName: 'Randomize Rows',
		name: 'randomizeRows',
		type: 'boolean',
		default: false,
		displayOptions: { show: { type: ['matrix'] } },
		description: 'Whether to shuffle the matrix rows for every respondent',
	},
	{
		displayName: 'Minimum Selections',
		name: 'minSelections',
		type: 'number',
		default: 0,
		typeOptions: { minValue: 0 },
		displayOptions: { show: { type: ['multiple-choice'] } },
		description: 'Fewest options a respondent must tick. Leave at 0 for no minimum.',
	},
	{
		displayName: 'Maximum Selections',
		name: 'maxSelections',
		type: 'number',
		default: 0,
		typeOptions: { minValue: 0 },
		displayOptions: { show: { type: ['multiple-choice'] } },
		description: 'Most options a respondent may tick. Leave at 0 for no limit.',
	},
];
