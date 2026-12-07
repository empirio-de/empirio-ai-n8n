import type { IDataObject, ILoadOptionsFunctions, INodePropertyOptions } from 'n8n-workflow';

import { empirioApiRequest, toSurveyId } from '../shared/transport';
import { RESULTS_LINK_EXCLUDED_TYPES } from './AnswerFilters';
import { supportedLocaleOptions } from './LocaleOptions';

interface PublishedQuestion {
	question_id: string | null;
	question: string;
	type: string | null;
}

/**
 * Question types that never carry an answer, so no analytics operation can say
 * anything about them.
 *
 * `content` is a display block — a heading, a paragraph, an image between two
 * questions. The catalogue endpoint lists it because it is part of the survey,
 * but aggregating or cross-tabulating it returns an empty bucket list, and it
 * sits first in most surveys, which puts it at the top of the dropdown.
 */
const UNANSWERABLE_QUESTION_TYPES = new Set(['content']);

/**
 * The answerable published questions of the currently selected survey that
 * `keep` accepts, as dropdown options.
 *
 * Backed by the complete published definition in `survey_get`. Draft-only
 * questions are deliberately excluded because no response can name them.
 */
async function publishedQuestionOptions(
	this: ILoadOptionsFunctions,
	keep: (question: PublishedQuestion) => boolean,
): Promise<INodePropertyOptions[]> {
	const surveyId = toSurveyId(
		this,
		this.getCurrentNodeParameter('surveyId', { extractValue: true }),
	);
	const response = await empirioApiRequest.call(this, 'GET', `/surveys/${surveyId}`);

	const published = response.published as { questions?: PublishedQuestion[] } | null | undefined;
	const questions = published?.questions ?? [];

	return questions
		.filter(
			(question): question is PublishedQuestion & { question_id: string } =>
				Boolean(question.question_id) &&
				!UNANSWERABLE_QUESTION_TYPES.has(question.type ?? '') &&
				keep(question),
		)
		.map((question) => ({
			name: question.question || question.question_id,
			value: question.question_id,
			description: question.type ?? undefined,
		}));
}

/** Fill the question dropdowns of the response reads and exports. */
export async function getQuestions(this: ILoadOptionsFunctions): Promise<INodePropertyOptions[]> {
	const operation = this.getCurrentNodeParameter('operation');
	// A matrix question is several sub-questions at once, which a
	// cross-tabulation of two questions has no cell layout for.
	return await publishedQuestionOptions.call(
		this,
		(question) => operation !== 'getCrosstab' || question.type !== 'matrix',
	);
}

/** The questions a results link can filter on: no email, phone or privacy question. */
export async function getResultsLinkFilterQuestions(
	this: ILoadOptionsFunctions,
): Promise<INodePropertyOptions[]> {
	return await publishedQuestionOptions.call(
		this,
		(question) => !RESULTS_LINK_EXCLUDED_TYPES.has(question.type ?? ''),
	);
}

interface DraftQuestion {
	question_id: string | null;
	question: string;
	type: string | null;
}

/**
 * Types that carry an answer list of any kind.
 *
 * `matrix` and `text-rating` are in here now that the option operations ask
 * *which* list they act on. Their lists are the two matrix axes rather than
 * `options`, and before the Which List field existed there was no way to name
 * one — so they were left out, and the dropdown hid the only questions that
 * have the axes the selector beside it offers.
 */
const OPTION_BEARING_TYPES = new Set([
	'single-choice',
	'multiple-choice',
	'image-single-choice',
	'image-multiple-choice',
	'dropdown',
	'ranking',
	'matrix',
	'text-rating',
]);

/**
 * Read the questions of the survey currently selected, from the **draft**.
 *
 * The opposite choice from `getQuestions`, and deliberately so. That one backs
 * the analytics operations and reads the published definition, because no
 * response can name a question that was never published. These back the editing
 * operations, where the draft is what is being changed: a question added by an
 * earlier node in the same workflow exists only there, and a survey that has
 * never been published has no published definition at all.
 */
async function loadDraftQuestions(this: ILoadOptionsFunctions): Promise<DraftQuestion[]> {
	const surveyId = toSurveyId(
		this,
		this.getCurrentNodeParameter('surveyId', { extractValue: true }),
	);
	const response = await empirioApiRequest.call(this, 'GET', `/surveys/${surveyId}`);

	const draft = response.draft as { questions?: DraftQuestion[] } | null | undefined;
	return (draft?.questions ?? []).filter((question) => Boolean(question.question_id));
}

/**
 * Numbered because survey wordings are routinely near-identical — "How
 * satisfied were you with delivery?" beside "…with support?" — and a dropdown
 * of those cannot be told apart. The number is the position the editor shows,
 * and it is counted over the whole list even where the list is filtered, so it
 * keeps pointing at the same question.
 */
const toOption = (question: DraftQuestion, index: number): INodePropertyOptions => ({
	name: `${index + 1}. ${question.question || question.question_id}`,
	value: question.question_id as string,
	description: question.type ?? undefined,
});

export async function getDraftQuestions(
	this: ILoadOptionsFunctions,
): Promise<INodePropertyOptions[]> {
	return (await loadDraftQuestions.call(this)).map(toOption);
}

/** The email questions of the draft, for the confirmation email settings on Update. */
/** The published File Upload questions, whose files Export Files can pack. */
export async function getFileQuestions(this: ILoadOptionsFunctions): Promise<INodePropertyOptions[]> {
	const surveyId = toSurveyId(this, this.getCurrentNodeParameter('surveyId', { extractValue: true }));
	const response = await empirioApiRequest.call(this, 'GET', `/surveys/${surveyId}`);
	const published = response.published as { questions?: PublishedQuestion[] } | null | undefined;
	return (published?.questions ?? [])
		.filter((question): question is PublishedQuestion & { question_id: string } =>
			Boolean(question.question_id) && question.type === 'file-upload',
		)
		.map((question) => ({ name: question.question || question.question_id, value: question.question_id }));
}

export async function getEmailQuestions(
	this: ILoadOptionsFunctions,
): Promise<INodePropertyOptions[]> {
	return (await loadDraftQuestions.call(this))
		.map((question, index) => ({ question, option: toOption(question, index) }))
		.filter(({ question }) => question.type === 'email')
		.map(({ option }) => option);
}

export async function getOptionQuestions(
	this: ILoadOptionsFunctions,
): Promise<INodePropertyOptions[]> {
	return (await loadDraftQuestions.call(this))
		.map((question, index) => ({ question, option: toOption(question, index) }))
		.filter(({ question }) => OPTION_BEARING_TYPES.has(question.type ?? ''))
		.map(({ option }) => option);
}

interface DraftOption {
	option_id?: string | null;
	label?: string;
}

/** The whole working draft, for the loaders that need more than its questions. */
async function loadDraft(this: ILoadOptionsFunctions): Promise<IDataObject> {
	const surveyId = toSurveyId(
		this,
		this.getCurrentNodeParameter('surveyId', { extractValue: true }),
	);
	const response = await empirioApiRequest.call(this, 'GET', `/surveys/${surveyId}`);
	return (response.draft ?? {}) as IDataObject;
}

/**
 * The options of the currently selected question, from the list the step names.
 *
 * `loadOptionsDependsOn` on the calling field lists all three of `surveyId.value`,
 * `questionId` and `field`, so n8n refetches — and clears a now-invalid
 * selection — whenever any of them changes.
 *
 * An option with no `option_id` is skipped: `survey_get` reports a handful of
 * legacy rows without one rather than inventing an identifier, and no operation
 * can name them, so offering one would be a choice that always fails.
 */
export async function getQuestionOptions(
	this: ILoadOptionsFunctions,
): Promise<INodePropertyOptions[]> {
	const questionId = this.getCurrentNodeParameter('questionId') as string | undefined;
	if (!questionId) return [];

	const field = (this.getCurrentNodeParameter('field') as string) || 'options';
	const draft = await loadDraft.call(this);
	const questions = (draft.questions ?? []) as Array<IDataObject>;
	const question = questions.find((candidate) => candidate.question_id === questionId);
	const options = (question?.[field] ?? []) as DraftOption[];

	return options
		.filter((option): option is DraftOption & { option_id: string } => Boolean(option.option_id))
		.map((option, index) => ({
			// Numbered because option labels repeat across a survey and sometimes
			// within one question — "Other", "None", "1".
			name: `${index + 1}. ${option.label ?? option.option_id}`,
			value: option.option_id,
		}));
}

/** Nested sortable solution rows cannot address the enclosing question row. */
export async function getRankingOptions(this: ILoadOptionsFunctions): Promise<INodePropertyOptions[]> {
	const draft = await loadDraft.call(this);
	return ((draft.questions ?? []) as IDataObject[]).filter(question => question.type === 'ranking')
		.flatMap(question => ((question.options ?? []) as DraftOption[])
			.filter(option => Boolean(option.option_id))
			.map((option, index) => ({
				name: `${question.question} — ${index + 1}. ${option.label ?? option.option_id}`,
				value: option.option_id!,
			})));
}

const CONDITION_WORDS: Record<string, string> = {
	equals: 'is',
	'not-equals': 'is not',
	contains: 'contains',
	'greater-than': 'is more than',
	'less-than': 'is less than',
	'is-set': 'is answered',
	'is-not-set': 'is not answered',
};

/** A URL parameter is set or not; a question is answered or not. */
const URL_PRESENCE_WORDS: Record<string, string> = {
	'is-set': 'is set',
	'is-not-set': 'is not set',
};

const ACTION_WORDS: Record<string, string> = {
	'skip-to': 'skip to',
	'show-question': 'show',
	'hide-question': 'hide',
	'end-survey': 'end the survey',
	'show-page': 'show page',
	'hide-page': 'hide page',
};

/**
 * The survey's logic rules, written out as sentences.
 *
 * Stored, a rule is identifiers — `equals opt_fa915b28 -> skip-to q_a3f8…` —
 * which nobody can pick from a list. The rule names a question, the question
 * names the option, and both are in the draft this already fetched, so the join
 * happens here.
 */
export async function getLogicRules(this: ILoadOptionsFunctions): Promise<INodePropertyOptions[]> {
	const draft = await loadDraft.call(this);
	const questions = (draft.questions ?? []) as Array<IDataObject>;
	const rules = (draft.logic_rules ?? []) as Array<IDataObject>;

	const questionText = (id: unknown): string => {
		const question = questions.find((candidate) => candidate.question_id === id);
		return (question?.question as string) ?? String(id);
	};

	const valueText = (rule: IDataObject): string => {
		const question = questions.find((candidate) => candidate.question_id === rule.question_id);
		const lists = question
			? ([question.options, question.matrix_rows, question.matrix_columns] as DraftOption[][])
			: [];
		return ((rule.values ?? []) as string[])
			.map((value) => {
				for (const list of lists) {
					const hit = Array.isArray(list) && list.find((option) => option?.option_id === value);
					if (hit) return `“${hit.label}”`;
				}
				return `“${value}”`;
			})
			.join(' or ');
	};

	return rules
		.filter((rule) => typeof rule.rule_id === 'string' && (rule.rule_id as string).length > 0)
		.map((rule, index) => {
			const action = ACTION_WORDS[rule.action as string] ?? String(rule.action);
			const target = rule.target_question_id
				? ` ${questionText(rule.target_question_id)}`
				: rule.target_page_id
					? ` ${rule.target_page_id}`
					: '';
			const condition =
				(rule.url_param ? URL_PRESENCE_WORDS[rule.condition as string] : undefined) ??
				CONDITION_WORDS[rule.condition as string] ??
				String(rule.condition);

			return {
				name: `${index + 1}. If ${rule.url_param ? `URL parameter ${rule.url_param}` : questionText(rule.question_id)} ${condition} ${valueText(rule)} → ${action}${target}`,
				value: rule.rule_id as string,
			};
		});
}

/**
 * The survey's own additional languages, not every locale empirio.ai supports.
 *
 * A translation for a locale the survey has not been opened to is **ignored
 * with a warning**, not refused — measured against the live API — so offering
 * all nine would put eight silent failures next to the right answer.
 */
export async function getSurveyLocales(
	this: ILoadOptionsFunctions,
): Promise<INodePropertyOptions[]> {
	const draft = await loadDraft.call(this);
	const language = ((draft.settings as IDataObject | undefined)?.language ?? {}) as IDataObject;
	const locales = Array.isArray(language.additional_locales) ? (language.additional_locales as unknown[]) : [];

	return locales
		.filter((locale): locale is string => typeof locale === 'string' && locale.length > 0)
		.map((locale) => ({
			name: supportedLocaleOptions.find((option) => option.value === locale)?.name ?? locale,
			value: locale,
		}));
}

/** Resolve the question and list beside the dropdown in the current builder row. */
export async function getBuilderQuestionOptions(
	this: ILoadOptionsFunctions,
): Promise<INodePropertyOptions[]> {
	return getQuestionOptions.call(
		new Proxy(this, {
			get(target, key) {
				if (key === 'getCurrentNodeParameter')
					return (name: string, options?: { extractValue?: boolean }) =>
						target.getCurrentNodeParameter(
							['questionId', 'field'].includes(name) ? `&${name}` : name,
							options,
						);
				const value = Reflect.get(target, key);
				return typeof value === 'function' ? value.bind(target) : value;
			},
		}),
	);
}

/** Resolve value choices from the selected rule unless its source is explicitly changed. */
export async function getBuilderRuleOptions(
	this: ILoadOptionsFunctions,
): Promise<INodePropertyOptions[]> {
	const draft = await loadDraft.call(this);
	const selected = this.getCurrentNodeParameter('&ruleFields') as string[] | undefined;
	const rules = (draft.logic_rules ?? []) as IDataObject[];
	const rule = rules.find((item) => item.rule_id === this.getCurrentNodeParameter('&ruleId'));
	const questionId = selected?.includes('question')
		? this.getCurrentNodeParameter('&questionId')
		: rule?.question_id;
	const question = ((draft.questions ?? []) as IDataObject[]).find(
		(item) => item.question_id === questionId,
	);
	return ((question?.options ?? []) as DraftOption[])
		.filter((option) => Boolean(option.option_id))
		.map((option, index) => ({
			name: `${index + 1}. ${option.label ?? option.option_id}`,
			value: option.option_id!,
		}));
}
