import type { INodeProperties } from 'n8n-workflow';

/**
 * A survey's copy in one of its other languages — the form `survey:update`'s
 * builder shows as its Translations rows (see `UpdateBuilder.ts`); not a
 * resource of its own.
 *
 * Two kinds of row, and they are two halves of one job rather than
 * alternatives. A locale that exists but is only partly translated falls back
 * to the master language **silently** — a respondent gets a welcome page in
 * their language and questions in somebody else's, with nothing on screen
 * saying so. Survey text without every question manufactures exactly that.
 */

export const translationFields: INodeProperties[] = [
	{
		displayName:
			'A language that is only <b>partly</b> translated falls back to the survey’s own language without saying so — a respondent reads a translated question above untranslated answers and has no way to tell. Translate the survey text <i>and</i> every question, or leave the language off. Text written for a language the survey has not been opened to is <b>ignored with a warning</b> rather than refused, so check <code>warnings</code> on the emitted item.',
		name: 'translationNotice',
		type: 'notice',
		default: '',
		displayOptions: { show: { resource: ['translation'] } },
	},
	{
		displayName: 'Language Name or ID',
		name: 'locale',
		type: 'options',
		typeOptions: { loadOptionsDependsOn: ['surveyId'], loadOptionsMethod: 'getSurveyLocales' },
		default: '',
		required: true,
		displayOptions: { show: { resource: ['translation'] } },
		description:
			'One of the survey’s additional languages. The list is empty until the survey has some — add them under Settings on a Survey Update first. Choose from the list, or specify an ID using an <a href="https://docs.n8n.io/code/expressions/">expression</a>.',
	},
	{
		displayName: 'Question Name or ID',
		name: 'questionId',
		type: 'options',
		typeOptions: { loadOptionsDependsOn: ['surveyId'], loadOptionsMethod: 'getDraftQuestions' },
		default: '',
		required: true,
		displayOptions: { show: { resource: ['translation'], operation: ['updateQuestion'] } },
		description:
			'The question to translate. Choose from the list, or specify an ID using an <a href="https://docs.n8n.io/code/expressions/">expression</a>.',
	},

	/* -------------------------------------------------------------------- */
	/*                          survey text row                             */
	/* -------------------------------------------------------------------- */
	{
		displayName: 'Text',
		name: 'text',
		type: 'collection',
		placeholder: 'Add Text',
		default: {},
		displayOptions: { show: { resource: ['translation'], operation: ['updateSurvey'] } },
		description: 'The translated copy. Only what you add here is written.',
		options: [
			{
				// Preserve saved translation-only updates after a package upgrade.
				displayName: 'Description',
				name: 'description',
				type: 'hidden',
				default: '',
			},
			{
				displayName: 'End Page Button Label',
				name: 'endButtonText',
				type: 'string',
				default: '',
				description: 'Translated label of the end-page button',
			},
			{
				displayName: 'End Page Text',
				name: 'endDescription',
				type: 'string',
				typeOptions: { rows: 3 },
				default: '',
				description: 'Translated end-page text',
			},
			{
				displayName: 'End Page Title',
				name: 'endTitle',
				type: 'string',
				default: '',
				description: 'Translated end-page title',
			},
			{
				displayName: 'Title',
				name: 'title',
				type: 'string',
				default: '',
				description: 'Translated survey title',
			},
			{
				displayName: 'Welcome Page Text',
				name: 'welcomeDescription',
				type: 'string',
				typeOptions: { rows: 3 },
				default: '',
				description: 'Translated welcome-page text',
			},
			{
				displayName: 'Welcome Page Title',
				name: 'welcomeTitle',
				type: 'string',
				default: '',
				description: 'Translated welcome-page title',
			},
		],
	},

	/* -------------------------------------------------------------------- */
	/*                          question text row                           */
	/* -------------------------------------------------------------------- */
	{
		displayName: 'Text',
		name: 'text',
		type: 'collection',
		placeholder: 'Add Text',
		default: {},
		displayOptions: { show: { resource: ['translation'], operation: ['updateQuestion'] } },
		description: 'The translated copy. Only what you add here is written.',
		options: [
			{
				displayName: 'Content',
				name: 'content',
				type: 'string',
				typeOptions: { rows: 3 },
				default: '',
				description: 'Translated body of a content block or privacy consent question',
			},
			{
				displayName: 'Question',
				name: 'question',
				type: 'string',
				default: '',
				description: 'Translated question text',
			},
			{
				displayName: 'Subtitle',
				name: 'subtitle',
				type: 'string',
				default: '',
				description: 'Translated subtitle',
			},
		],
	},
	// Never shown: `UpdateBuilder.ts` drops it from the rows and fills
	// `optionLabels` itself from an Answer row. It stays declared because it is
	// the shape `buildQuestionTranslationIntoBody` reads.
	{
		displayName: 'Answer Labels',
		name: 'optionLabels',
		type: 'fixedCollection',
		typeOptions: { multipleValues: true, sortable: true },
		placeholder: 'Add Answer',
		default: {},
		displayOptions: { show: { resource: ['translation'], operation: ['updateQuestion'] } },
		description:
			'One row per answer option. A question translated without its answers shows a respondent translated wording above untranslated choices, which is worse than leaving both alone.',
		options: [
			{
				displayName: 'Answer',
				name: 'label',
				values: [
					{
						displayName: 'Answer Option Name or ID',
						name: 'optionId',
						required: true,
						type: 'options',
						typeOptions: {
							loadOptionsDependsOn: ['surveyId', 'questionId'],
							loadOptionsMethod: 'getQuestionOptions',
						},
						default: '',
						description:
							'The option in the survey’s own language. Choose from the list, or specify an ID using an <a href="https://docs.n8n.io/code/expressions/">expression</a>.',
					},
					{
						displayName: 'Translation',
						name: 'label',
						required: true,
						type: 'string',
						default: '',
						description: 'What a respondent reading this language sees instead',
					},
				],
			},
		],
	},

	/**
	 * Asked rather than defaulted, and it is the one field here that exists for a
	 * reason nobody would guess. Left out of the request, the platform records
	 * the text as **reviewed**, on the reasonable assumption that whoever typed
	 * it read it — and the likeliest workflow here is a translation service
	 * feeding empirio.ai, for which that is wrong on every run.
	 *
	 * `pending` is deliberately absent: it means nobody has written this yet, and
	 * an operation that just wrote it cannot truthfully say so.
	 */
	{
		displayName: 'Where This Translation Came From',
		name: 'status',
		type: 'options',
		default: 'ai_generated',
		displayOptions: { show: { resource: ['translation'] } },
		options: [
			{ name: 'Machine Translated', value: 'ai_generated' },
			{ name: 'Mark as Out of Date', value: 'outdated' },
			{ name: 'Written or Checked by a Person', value: 'reviewed' },
		],
		description:
			'Drives the translation status shown in empirio.ai. Leave it on machine translated when the text comes from a translation service — otherwise it is recorded as checked by a person, and nobody will know to read it.',
	},
];
