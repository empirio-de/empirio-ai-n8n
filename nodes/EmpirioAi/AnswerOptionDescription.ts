import type { INodeProperties } from 'n8n-workflow';

/**
 * The answer list of one question.
 *
 * A survey's option list is the part of it that changes while it is running: a
 * new product, a new region, a new team. Doing that through `survey:update`'s
 * JSON input means writing an `option_operations` entry by hand; these fields
 * are the form its builder shows instead, as the Answer Options rows (see
 * `UpdateBuilder.ts`). They are not a resource of their own.
 *
 * Renaming is a separate action from delete-and-add, and the distinction
 * matters more than it looks: a rename keeps the option's identity, so every
 * response that named it, every logic rule that tests for it and every
 * translation of it stay attached. Delete-and-add detaches all three silently.
 */

export const answerOptionFields: INodeProperties[] = [
	/**
	 * What a delete costs, on screen while the node is configured. n8n shows an
	 * operation's own description only while the Operation dropdown is open, and
	 * this is the one where the cost is invisible afterwards: nothing disappears
	 * from the survey that the author is looking at.
	 */
	{
		displayName:
			'Deleting an option removes invalid comparison values from rules that test for it. <b>Rules with no remaining values stop matching</b>, and the responses that chose it keep their answer while it stops naming anything. Renaming is almost always what is wanted instead — it keeps the answers, the rules and the translations attached. Whatever a delete pruned is reported in <code>warnings</code> on the emitted item, and that is the only account of it this workflow gets.',
		name: 'deleteOptionNotice',
		type: 'notice',
		default: '',
		displayOptions: { show: { resource: ['answerOption'], operation: ['delete'] } },
	},
	{
		displayName: 'Question Name or ID',
		name: 'questionId',
		type: 'options',
		typeOptions: {
			loadOptionsDependsOn: ['surveyId.value'],
			loadOptionsMethod: 'getOptionQuestions',
		},
		default: '',
		required: true,
		displayOptions: { show: { resource: ['answerOption'] } },
		description:
			'The question whose answer list this acts on. Only questions that have one are offered. Choose from the list, or specify an ID using an <a href="https://docs.n8n.io/code/expressions/">expression</a>.',
	},
	{
		displayName: 'Which List',
		name: 'field',
		type: 'options',
		default: 'options',
		displayOptions: { show: { resource: ['answerOption'] } },
		options: [
			{ name: 'Answer Options', value: 'options' },
			{ name: 'Matrix Columns', value: 'matrix_columns' },
			{ name: 'Matrix Rows', value: 'matrix_rows' },
		],
		description:
			'Answer Options is what the choice types, ranking and the two image types use. A matrix question keeps its statements in Matrix Rows and its scale in Matrix Columns; a text rating keeps its scale in Matrix Columns.',
	},
	{
		displayName: 'Answer Option Name or ID',
		name: 'optionId',
		type: 'options',
		typeOptions: {
			// All three, so a changed question or list clears a now-invalid choice
			// instead of leaving an id that belongs somewhere else.
			loadOptionsDependsOn: ['surveyId.value', 'questionId', 'field'],
			loadOptionsMethod: 'getQuestionOptions',
		},
		default: '',
		required: true,
		displayOptions: { show: { resource: ['answerOption'], operation: ['delete', 'rename'] } },
		description:
			'The option to act on. Choose from the list, or specify an ID using an <a href="https://docs.n8n.io/code/expressions/">expression</a>.',
	},
	{
		displayName: 'Label',
		name: 'label',
		type: 'string',
		default: '',
		required: true,
		placeholder: 'e.g. Social media',
		displayOptions: { show: { resource: ['answerOption'], operation: ['create'] } },
		description: 'The wording respondents see for this option',
	},
	{
		displayName: 'Label',
		name: 'label',
		type: 'string',
		default: '',
		required: true,
		displayOptions: { show: { resource: ['answerOption'], operation: ['rename'] } },
		description:
			'The new wording. Answers already given keep pointing at this option, but translations do not follow — they are stored per option, so every other language keeps the old wording until it is translated again.',
	},
	{
		displayName: 'Option Image URL',
		name: 'imageUrl',
		type: 'string',
		default: '',
		displayOptions: { show: { resource: ['answerOption'], operation: ['create', 'rename'] } },
		description:
			'Only for the two image question types: an HTTPS link to a PNG, JPEG or WebP (at most 5 MiB, 6,000 pixels per side and 16 megapixels) that empirio.ai fetches and stores. Leave empty for every other type.',
	},
];
