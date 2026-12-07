import type { INodeProperties } from 'n8n-workflow';

import { correctOptionField, questionScoringFields } from './QuestionScoring';
import { questionSettingsFields } from './QuestionSettings';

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
 * QuestionTransformer can filter against the same source rather than a second copy
 * that drifts.
 */

/** Types that carry a list of answer options. */
export const OPTION_TYPES = [
	'multiple-choice',
	'dropdown',
	'single-choice',
	'ranking',
	'image-single-choice',
	'image-multiple-choice',
] as const;

/** The two whose options additionally carry a picture. */
export const IMAGE_OPTION_TYPES = ['image-single-choice', 'image-multiple-choice'] as const;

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
	'multiple-choice': ['question', 'subtitle', 'show_subtitle', 'required', 'options', 'randomize_options', 'allow_other', 'min_selections', 'max_selections', 'presentation', 'scoring'],
	'content': ['question', 'content', 'presentation'],
	'date': ['question', 'subtitle', 'show_subtitle', 'required', 'presentation'],
	'dropdown': ['question', 'subtitle', 'show_subtitle', 'required', 'options', 'randomize_options', 'allow_other', 'presentation', 'scoring'],
	'email': ['question', 'subtitle', 'show_subtitle', 'required', 'presentation'],
	'matrix': ['question', 'subtitle', 'show_subtitle', 'required', 'matrix_rows', 'matrix_columns', 'randomize_rows', 'presentation'],
	'single-choice': ['question', 'subtitle', 'show_subtitle', 'required', 'options', 'randomize_options', 'allow_other', 'presentation', 'scoring'],
	'image-single-choice': ['question', 'subtitle', 'show_subtitle', 'required', 'options', 'randomize_options', 'presentation', 'scoring'],
	'image-multiple-choice': ['question', 'subtitle', 'show_subtitle', 'required', 'options', 'randomize_options', 'min_selections', 'max_selections', 'presentation', 'scoring'],
	'nps': ['question', 'subtitle', 'show_subtitle', 'required', 'presentation'],
	'number': ['question', 'subtitle', 'show_subtitle', 'required', 'presentation', 'scoring'],
	'phone': ['question', 'subtitle', 'show_subtitle', 'required', 'presentation'],
	'privacy': ['question', 'required', 'content', 'privacy_checkbox_label', 'presentation'],
	'ranking': ['question', 'subtitle', 'show_subtitle', 'required', 'options', 'randomize_options', 'presentation', 'scoring'],
	'rating': ['question', 'subtitle', 'show_subtitle', 'required', 'min', 'max', 'presentation'],
	'scale': ['question', 'subtitle', 'show_subtitle', 'required', 'min', 'max', 'scale_labels', 'presentation'],
	'text': ['question', 'subtitle', 'show_subtitle', 'required', 'presentation'],
	'text-long': ['question', 'subtitle', 'show_subtitle', 'required', 'presentation'],
	'text-rating': ['question', 'subtitle', 'show_subtitle', 'required', 'matrix_columns', 'presentation'],
	'thumbs': ['question', 'subtitle', 'show_subtitle', 'required', 'max', 'presentation'],
	'yes-no': ['question', 'subtitle', 'show_subtitle', 'required', 'presentation', 'scoring'],
	'file-upload': ['question', 'subtitle', 'show_subtitle', 'required', 'file_types', 'max_files', 'presentation'],
	'booking': ['question', 'subtitle', 'show_subtitle', 'required', 'availability', 'capacity', 'min_notice_hours', 'presentation'],
	'scheduling-poll': ['question', 'subtitle', 'show_subtitle', 'required', 'availability', 'allow_multiple', 'presentation'],
};

/**
 * Type names and descriptions taken verbatim from the empirio.ai editor's own
 * question picker (`src/lib/i18n/locales/en-US.ts`, key `questionTypes`), only
 * re-cased to the Title Case n8n uses for option names.
 *
 * All twenty-four of the picker's entries. The two image types used to be absent,
 * because an option image could only arrive as an uploaded file and a question
 * list carrying one would have had its pictures stripped. `Image URL` on an
 * option takes the address of an image the API fetches, so they belong here now
 * like every other type.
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
	{ name: 'Appointment Booking', value: 'booking', description: 'Book one time slot' },
	{ name: 'Content', value: 'content', description: 'Add text, headings, images' },
	{ name: 'Date', value: 'date', description: 'Pick a date' },
	{ name: 'Dropdown', value: 'dropdown', description: 'Select from a dropdown' },
	{ name: 'Email', value: 'email', description: 'Collect email addresses' },
	{ name: 'File Upload', value: 'file-upload', description: 'Participants attach files' },
	{ name: 'Image Multiple Choice', value: 'image-multiple-choice', description: 'Images as answer options (multi-select)' },
	{ name: 'Image Single Choice', value: 'image-single-choice', description: 'Images as answer options (single select)' },
	{ name: 'Long Text', value: 'text-long', description: 'Multi-line text area' },
	{ name: 'Matrix', value: 'matrix', description: 'Multiple questions in a grid' },
	{ name: 'Multiple Choice', value: 'multiple-choice', description: 'Choose multiple options' },
	{ name: 'Number', value: 'number', description: 'Numeric answers only' },
	{ name: 'Number Rating', value: 'scale', description: 'Rate with numbers' },
	{ name: 'NPS', value: 'nps', description: 'Recommend score from 0–10' },
	{ name: 'Phone', value: 'phone', description: 'Collect phone numbers' },
	{ name: 'Privacy Policy', value: 'privacy', description: 'Require consent to continue' },
	{ name: 'Ranking', value: 'ranking', description: 'Sort options via drag & drop' },
	{ name: 'Scheduling Poll', value: 'scheduling-poll', description: 'Mark all times that suit' },
	{ name: 'Short Text', value: 'text', description: 'Single line answer' },
	{ name: 'Single Choice', value: 'single-choice', description: 'Choose one option' },
	{ name: 'Star Rating', value: 'rating', description: 'Rate with stars' },
	{ name: 'Text Rating', value: 'text-rating', description: 'Rate with text columns' },
	{ name: 'Thumbs', value: 'thumbs', description: 'Thumbs up or down' },
	{ name: 'Yes / No', value: 'yes-no', description: 'Binary choice question' },
];

/**
 * A sortable list of labels, used for answer options, matrix rows and columns.
 *
 * `withCorrect` adds the quiz Correct toggle to every row. Only the answer
 * options take it: a quiz scores choice questions by their options, never by a
 * matrix row or column.
 */
function labelList(
	name: string,
	displayName: string,
	placeholder: string,
	description: string,
	showForTypes: readonly string[],
	withCorrect = false,
): INodeProperties {
	return {
		displayName,
		name,
		type: 'fixedCollection',
		required: true,
		typeOptions: { multipleValues: true, sortable: true },
		placeholder,
		default: {},
		displayOptions: { show: { type: [...showForTypes] } },
		description: `Required. ${description.replace(/\.$/, '')}.`,
		options: [
			{
				name: 'entry',
				displayName: 'Entry',
				values: [
					{
						displayName: 'Label',
						name: 'label',
						required: true,
						type: 'string',
						default: '',
						description: 'Text shown to the respondent (max 200 characters)',
					},
					{
						displayName: 'Image URL',
						name: 'imageUrl',
						type: 'string',
						default: '',
						placeholder: 'e.g. https://cdn.example.com/gravel.png',
						// No `displayOptions`, deliberately. This field lives in a
						// fixedCollection nested inside another one, and n8n resolves a
						// nested entry's visibility against its own siblings — the
						// question's `type` is one level up and invisible from here.
						// A rule naming it does not hide the field, it *drops the value*:
						// the option arrived with its URL stored in the workflow and
						// absent from the request, so every picture silently went
						// missing. Shown for every option type instead, and the
						// description says where it applies. A value on a type that
						// draws no pictures is *refused* by the API, not dropped —
						// dropping it in the canonicalizer was tried and made all 42
						// production surveys that carry one answer
						// `SURVEY_NOT_CANONICAL` on their next publish.
						description:
							'The picture shown for this option. Only Image Single Choice and Image Multiple Choice draw one, and only on Options — a value on any other question type, or on a matrix row or column, is refused by name rather than stored and ignored. Give an `https` URL and empirio.ai fetches the image, checks it is a PNG, JPEG or WebP of at most 5 MiB, 6,000 pixels per side and 16 megapixels, and stores it. The storage path Survey → Get reports is also accepted, which is what lets a survey be read and written back unchanged.',
					},
					...(withCorrect ? [correctOptionField] : []),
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
		required: true,
		type: 'options',
		options: QUESTION_TYPE_OPTIONS,
		default: 'single-choice',
		description: 'The kind of answer this question collects',
	},
	{
		displayName: 'Question',
		name: 'question',
		required: true,
		type: 'string',
		default: '',
		placeholder: 'e.g. How satisfied are you with our support?',
		description: 'The question text shown to the respondent',
	},
	{
		displayName: 'Subtitle',
		name: 'subtitle',
		type: 'string',
		default: '',
		displayOptions: { hide: { type: ['content', 'privacy'] } },
		description: 'Explanatory line shown under the question',
	},
	labelList(
		'options',
		'Answer Options',
		'Add Option',
		'The options a respondent can choose from. Choice questions need at least two.',
		OPTION_TYPES,
		true,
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
		// A collection beside `type`, so it shows for scales only; its two
		// captions depend on nothing else and sit inside it under their API names.
		displayName: 'Scale Labels',
		name: 'scaleLabels',
		type: 'collection',
		placeholder: 'Add Label',
		default: {},
		displayOptions: { show: { type: ['scale'] } },
		description: 'Captions shown under the lowest and the highest value',
		options: [
			{
				displayName: 'Highest Label',
				name: 'max',
				type: 'string',
				default: '',
				placeholder: 'e.g. Completely',
				description: 'Caption shown under the highest value',
			},
			{
				displayName: 'Lowest Label',
				name: 'min',
				type: 'string',
				default: '',
				placeholder: 'e.g. Not at all',
				description: 'Caption shown under the lowest value',
			},
		],
	},
	{
		displayName: 'Content',
		name: 'content',
		required: true,
		type: 'string',
		typeOptions: { rows: 4 },
		default: '',
		displayOptions: { show: { type: ['content', 'privacy'] } },
		description: 'The text block shown to the respondent. Images (`&lt;img&gt;` with an `https` URL, imported like an option image: PNG, JPEG or WebP, at most 5 MiB, 6,000 pixels per side and 16 megapixels) only in content blocks.',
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
	// The question settings dialog's own order follows.
	{
		displayName: 'Required',
		name: 'required',
		type: 'boolean',
		default: false,
		displayOptions: { hide: { type: ['content'] } },
		description: 'Whether the respondent must answer before continuing',
	},
	{
		displayName: 'Allow Other Option',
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
		displayName: 'Limit Number of Selections',
		name: 'limitSelections',
		type: 'boolean',
		default: false,
		displayOptions: { show: { type: ['multiple-choice', 'image-multiple-choice'] } },
		description: 'Whether respondents have to tick at least or at most a number of options',
	},
	{
		displayName: 'Minimum Selections',
		name: 'minSelections',
		type: 'number',
		default: 0,
		typeOptions: { minValue: 0 },
		displayOptions: {
			show: { type: ['multiple-choice', 'image-multiple-choice'], limitSelections: [true] },
		},
		description:
			'Fewest options a respondent must tick. Leave at 0 for no minimum. Any value above 0 makes the question mandatory \u2014 an empty answer cannot satisfy a minimum, so a respondent who skips it is refused \u2014 which means it has to be used together with "Required". The node refuses the two settings when they disagree.',
	},
	{
		displayName: 'Maximum Selections',
		name: 'maxSelections',
		type: 'number',
		default: 0,
		typeOptions: { minValue: 0 },
		displayOptions: {
			show: { type: ['multiple-choice', 'image-multiple-choice'], limitSelections: [true] },
		},
		description: 'Most options a respondent may tick. Leave at 0 for no limit.',
	},
	{
		displayName: 'Randomize Matrix Rows',
		name: 'randomizeRows',
		type: 'boolean',
		default: false,
		displayOptions: { show: { type: ['matrix'] } },
		description: 'Whether to shuffle the matrix rows for every respondent',
	},
	// File and appointment settings, shown only for their three types. See
	// `QuestionSettings.ts`.
	...questionSettingsFields,
	// Quiz scoring and the result display, last because most questions use
	// neither. See `QuestionScoring.ts`.
	...questionScoringFields,
];
