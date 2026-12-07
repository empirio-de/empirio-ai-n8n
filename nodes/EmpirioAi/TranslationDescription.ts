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
		typeOptions: {
			loadOptionsDependsOn: ['surveyId.value'],
			loadOptionsMethod: 'getSurveyLocales',
		},
		default: '',
		required: true,
		displayOptions: { show: { resource: ['translation'] } },
		description:
			'One of the survey’s additional languages. The list is empty until the survey has some — add them under Settings in Survey → Update first. Choose from the list, or specify an ID using an <a href="https://docs.n8n.io/code/expressions/">expression</a>.',
	},
	{
		displayName: 'Question Name or ID',
		name: 'questionId',
		type: 'options',
		typeOptions: {
			loadOptionsDependsOn: ['surveyId.value'],
			loadOptionsMethod: 'getDraftQuestions',
		},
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
		// `translations.metadata.<locale>` in the API's structure: the title, then
		// the welcome page, the end page and the confirmation email as collections of their own.
		options: [
			{
				displayName: 'Confirmation Email',
				name: 'confirmation',
				type: 'collection',
				placeholder: 'Add Text',
				default: {},
				description: "The confirmation email for respondents who answered in this language. Only what you add here is written. Without its own texts this language gets its standard texts; each language counts on its own.",
				options: [
					{
						displayName: 'Message',
						name: 'body',
						type: 'string',
						typeOptions: { rows: 3 },
						default: '',
						displayOptions: { hide: { removeOwnTexts: [true] } },
						description: 'Text of the confirmation email in this language, plain text, at most 10,000 characters. Keep every placeholder ({{surveyTitle}}, {{date}}, {{time}}, {{answer:&lt;question ID&gt;}}).',
					},
					{
						displayName: 'Remove Own Texts',
						name: 'removeOwnTexts',
						type: 'boolean',
						default: true,
						description: "Whether to remove this language's own subject and text. Respondents who answered in it then get this language's standard texts.",
					},
					{
						displayName: 'Subject',
						name: 'subject',
						type: 'string',
						default: '',
						displayOptions: { hide: { removeOwnTexts: [true] } },
						description: 'Subject of the confirmation email in this language, at most 200 characters. Keep every placeholder ({{surveyTitle}}, {{date}}, {{time}}).',
					},
				],
			},
			{
				displayName: 'End Page',
				name: 'endPage',
				type: 'collection',
				placeholder: 'Add Text',
				default: {},
				description: 'The translated end page. Only what you add here is written.',
				options: [
					{
						displayName: 'Button Text',
						name: 'customButtonText',
						type: 'string',
						default: '',
						description: 'Translated label of your own end-page button',
					},
					{
						displayName: 'Description',
						name: 'description',
						type: 'string',
						typeOptions: { rows: 3 },
						default: '',
						description: 'Translated end-page text. An `&lt;img&gt;` whose `src` is an `https` URL is imported like an option image (PNG, JPEG or WebP, at most 5 MiB, 6,000 pixels per side and 16 megapixels); a storage path a survey read reports is kept.',
					},
					{
						displayName: 'Title',
						name: 'title',
						type: 'string',
						default: '',
						description: 'Translated end-page title',
					},
				],
			},
			{
				displayName: 'Title',
				name: 'title',
				type: 'string',
				default: '',
				description: 'Translated survey title',
			},
			{
				displayName: 'Welcome Page',
				name: 'welcomePage',
				type: 'collection',
				placeholder: 'Add Text',
				default: {},
				description: 'The translated welcome page. Only what you add here is written.',
				options: [
					{
						displayName: 'Description',
						name: 'description',
						type: 'string',
						typeOptions: { rows: 3 },
						default: '',
						description: 'Translated welcome-page text. An `&lt;img&gt;` whose `src` is an `https` URL is imported like an option image (PNG, JPEG or WebP, at most 5 MiB, 6,000 pixels per side and 16 megapixels); a storage path a survey read reports is kept.',
					},
					{
						displayName: 'Title',
						name: 'title',
						type: 'string',
						default: '',
						description: 'Translated welcome-page title',
					},
				],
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
				description: 'Translated body of a content block or privacy consent question. Images (`&lt;img&gt;` with an `https` URL, imported like an option image: PNG, JPEG or WebP, at most 5 MiB, 6,000 pixels per side and 16 megapixels) only in content blocks.',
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
							loadOptionsDependsOn: ['surveyId.value', 'questionId'],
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
