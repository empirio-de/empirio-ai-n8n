import type { INodeProperties } from 'n8n-workflow';

import { questionEntryFields } from './QuestionBuilder';
import { questionScoringUpdateFields } from './QuestionScoring';
import { correctOrderField } from './QuestionRanking';
import { questionSettingsUpdateFields } from './QuestionSettings';

/**
 * The form for editing one question of an existing survey.
 *
 * It is not a resource of its own: `survey:update`'s builder turns these fields
 * into its Questions rows (see `UpdateBuilder.ts`), which saves an author the
 * `question_operations` vocabulary, position shape and question shape that the
 * JSON input asks for. The `resource`/`operation` conditions below are the keys
 * the builder maps to row actions.
 */

/**
 * The question form of `survey:create`'s builder, reused for the Update
 * builder's Add row.
 *
 * Each field keeps its own `displayOptions` — which is what makes the form
 * type-aware, showing answer options for a choice question and a maximum for a
 * rating. `operation: ['create']` is the key `rowFields` maps to the Add row;
 * it replaces `resource` and `operation` with a leading `edit` condition.
 * Reusing the objects rather than restating them is the point: a type that
 * gains a field gains it in both builders at once.
 */
const questionFormFields: INodeProperties[] = questionEntryFields.map((field) => ({
	...field,
	displayOptions: {
		...field.displayOptions,
		show: {
			resource: ['question'],
			operation: ['create'],
			...field.displayOptions?.show,
		},
	},
}));

export const questionFields: INodeProperties[] = [
	/**
	 * The one place an author reads what a delete costs *before* running it.
	 * n8n shows an operation's own `description` only while the Operation
	 * dropdown is open, so "along with the answers already given to it" is gone
	 * from the screen by the time the node is configured — the same reasoning
	 * that put a notice on `survey:revertDraft`, and it applies with more force
	 * here: a discarded draft is unpublished work, these are answers respondents
	 * actually gave.
	 *
	 * A notice rather than a confirmation toggle, and that is deliberate: a
	 * toggle earns its place where an operation has a *selector* that can
	 * escalate what it reaches — `response:delete`'s mode can turn a named list
	 * of IDs into every response in the survey — and this one names exactly one
	 * question by ID. There is nothing to escalate, so a toggle would only make
	 * every legitimate use refuse until someone switched it on.
	 */
	{
		displayName:
			'This deletes the question <b>and every answer already given to it</b>. Both go from the working draft immediately, and no call this node can make brings them back — a published survey keeps serving the old version until you publish again, but the answers are gone either way. The item this operation emits carries the question&apos;s wording and type under <code>applied_changes.question_changes.deleted</code>, which is the only account of what was removed that this workflow gets: by the time a later node runs there is nothing left to look up.',
		name: 'deleteQuestionNotice',
		type: 'notice',
		default: '',
		displayOptions: { show: { resource: ['question'], operation: ['delete'] } },
	},

	/* -------------------------------------------------------------------- */
	/*                               add row                                */
	/* -------------------------------------------------------------------- */
	...questionFormFields,
	{
		displayName: 'Position',
		name: 'position',
		type: 'options',
		default: 'end',
		displayOptions: { show: { resource: ['question'], operation: ['create'] } },
		options: [
			{ name: 'After Another Question', value: 'after' },
			{ name: 'At the Beginning', value: 'start' },
			{ name: 'At the End', value: 'end' },
			{ name: 'Before Another Question', value: 'before' },
		],
		description: 'Where the new question goes in the survey',
	},
	{
		displayName: 'Reference Question Name or ID',
		name: 'positionQuestionId',
		type: 'options',
		typeOptions: { loadOptionsDependsOn: ['surveyId.value'], loadOptionsMethod: 'getDraftQuestions' },
		default: '',
		required: true,
		displayOptions: {
			show: {
				resource: ['question'],
				operation: ['create'],
				position: ['before', 'after'],
			},
		},
		description:
			'The question the new one is placed next to. Choose from the list, or specify an ID using an <a href="https://docs.n8n.io/code/expressions/">expression</a>.',
	},

	/* -------------------------------------------------------------------- */
	/*                          update / delete row                         */
	/* -------------------------------------------------------------------- */
	{
		displayName: 'Question Name or ID',
		name: 'questionId',
		type: 'options',
		typeOptions: { loadOptionsDependsOn: ['surveyId.value'], loadOptionsMethod: 'getDraftQuestions' },
		default: '',
		required: true,
		displayOptions: { show: { resource: ['question'], operation: ['delete', 'update'] } },
		description:
			'The question to act on, from the survey’s working draft. Choose from the list, or specify an ID using an <a href="https://docs.n8n.io/code/expressions/">expression</a>.',
	},

	/* -------------------------------------------------------------------- */
	/*                              update row                              */
	/* -------------------------------------------------------------------- */
	{
		// A row field, not one of Update Fields below: the dropdown lists the
		// options of the question chosen in this row, and n8n resolves the
		// `&questionId` it depends on only between siblings of the row.
		// `rowFields` in UpdateBuilder.ts swaps `getQuestionOptions` for its
		// builder variant.
		displayName: 'Correct Answer Names or IDs',
		name: 'correctOptionIds',
		type: 'multiOptions',
		typeOptions: { loadOptionsDependsOn: ['surveyId.value', 'questionId'], loadOptionsMethod: 'getQuestionOptions' },
		default: [],
		displayOptions: { show: { resource: ['question'], operation: ['update'] } },
		description:
			'The answer options that are correct in a quiz. For choice and dropdown questions. Leave empty to keep the stored solution. Single Choice, Dropdown and Image Single Choice take exactly one. Choose from the list, or specify IDs using an <a href="https://docs.n8n.io/code/expressions/">expression</a>.',
	},
	{ ...correctOrderField(true), displayOptions: { show: { resource: ['question'], operation: ['update'] } } },
	{
		displayName: 'Update Fields',
		name: 'updateFields',
		type: 'collection',
		placeholder: 'Add field',
		default: {},
		displayOptions: { show: { resource: ['question'], operation: ['update'] } },
		// The canvas (wording, subtitle), then the question settings dialog's order: Required,
		// the file and appointment settings, and the quiz's or live poll's own settings.
		options: [
			{
				displayName: 'Question',
				name: 'question',
				type: 'string',
				default: '',
				description: 'New wording shown to the respondent',
			},
			{
				displayName: 'Subtitle',
				name: 'subtitle',
				type: 'string',
				default: '',
				description:
					'Second line shown under the question. Not accepted on a content block or a privacy question — the API refuses the call for those two rather than ignoring the field.',
			},
			{
				displayName: 'Remove Subtitle',
				name: 'clearSubtitle',
				type: 'boolean',
				default: false,
				description:
					'Whether to stop showing the subtitle. This wins over the Subtitle field. On multiple-choice questions empirio.ai keeps its own "several answers possible" hint in the field, but respondents no longer see it.',
			},
			{
				displayName: 'Required',
				name: 'required',
				type: 'boolean',
				default: false,
				description:
					'Whether the respondent must answer before continuing. Not accepted on a content block, which collects nothing, or on a privacy question, where consent is always required — the API refuses the call for those two rather than ignoring the field.',
			},
			...questionSettingsUpdateFields,
			...questionScoringUpdateFields,
		],
	},
];
