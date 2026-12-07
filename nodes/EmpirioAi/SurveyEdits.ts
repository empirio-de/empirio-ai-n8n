// Survey edits from the Update builder: question, option, logic-rule and translation changes built
// into the edit request body.
import {
	NodeOperationError,
	type IDataObject,
	type IExecuteSingleFunctions,
	type IHttpRequestOptions,
	type PreSendAction,
} from 'n8n-workflow';

import { scoringPatchFromFields } from './QuestionScoring';
import { questionSettingsFrom } from './QuestionSettings';
import { questionEntryFromParameters, questionEntryToApi } from './QuestionTransformer';

/**
 * Read the insert position of a question added through the Update builder.
 *
 * "At the Beginning" becomes `index 0` rather than a position type of its own:
 * the API has no `start`, and asking an author for a zero-based index to say
 * "first" is the sort of thing these forms exist to remove.
 */
function insertPositionFromParameters(this: IExecuteSingleFunctions): IDataObject {
	const choice = String(this.getNodeParameter('position', 'end') ?? 'end');

	if (choice === 'start') return { type: 'index', value: 0 };
	if (choice !== 'before' && choice !== 'after') return { type: 'end' };

	const questionId = String(this.getNodeParameter('positionQuestionId', '') ?? '').trim();
	if (questionId.length === 0) {
		throw new NodeOperationError(this.getNode(), 'No reference question', {
			message: `Choose the question to place the new one ${choice}`,
		});
	}

	return { type: choice, question_id: questionId };
}

/** Put one `question_operations` entry on the body. */
function withQuestionOperation(
	requestOptions: IHttpRequestOptions,
	operation: IDataObject,
): IHttpRequestOptions {
	requestOptions.body = {
		...((requestOptions.body as IDataObject) ?? {}),
		mode: 'manual',
		question_operations: [operation],
	};
	return requestOptions;
}

export const buildQuestionAddIntoBody: PreSendAction = async function (
	this: IExecuteSingleFunctions,
	requestOptions: IHttpRequestOptions,
): Promise<IHttpRequestOptions> {
	return withQuestionOperation(requestOptions, {
		op: 'add',
		position: insertPositionFromParameters.call(this),
		question: questionEntryToApi.call(this, questionEntryFromParameters.call(this), 0),
	});
};

export const buildQuestionDeleteIntoBody: PreSendAction = async function (
	this: IExecuteSingleFunctions,
	requestOptions: IHttpRequestOptions,
): Promise<IHttpRequestOptions> {
	return withQuestionOperation(requestOptions, {
		op: 'delete',
		question_id: requireId.call(this, 'questionId', 'a question'),
	});
};

/**
 * Build the `update` operation from the fields the author added.
 *
 * A collection reports only what was added, which is the distinction this
 * operation rests on: a field left out keeps its stored value. The one thing a
 * collection cannot say is "remove the subtitle" — an added-but-empty string is
 * indistinguishable from an author who cleared the box by accident — so that
 * gets a toggle of its own, the same shape the run-window fields use.
 *
 * Scoped to wording, subtitle and the answer requirement. Changing a question's
 * *type* or replacing its answer list invalidates answers already given, so
 * those stay on `survey:update`'s Question Operations, where the shape of what
 * is happening is visible.
 */
export const buildQuestionUpdateIntoBody: PreSendAction = async function (
	this: IExecuteSingleFunctions,
	requestOptions: IHttpRequestOptions,
): Promise<IHttpRequestOptions> {
	const fields = (this.getNodeParameter('updateFields', {}) ?? {}) as IDataObject;
	const changes: IDataObject = {};

	const question = String(fields.question ?? '').trim();
	if (question.length > 0) changes.question = question;

	if (fields.clearSubtitle === true) {
		changes.subtitle = '';
		// `show_subtitle: false` travels with it, and without that the toggle is a
		// lie on the two multi-select types. Those carry a subtitle the platform
		// materialises rather than one the author wrote — the "several answers
		// possible" hint — and an empty subtitle reads to the platform as no
		// subtitle, so it puts the hint back and switches it on. Measured live:
		// clearing alone left `subtitle: "Mehrfach-Auswahl möglich",
		// show_subtitle: true`. The flag is what stops respondents seeing one.
		changes.show_subtitle = false;
	} else {
		const subtitle = String(fields.subtitle ?? '').trim();
		if (subtitle.length > 0) {
			changes.subtitle = subtitle;
			// Stored but never rendered without the flag — the same pairing
			// `questionEntryToApi` makes when a builder row carries a subtitle.
			changes.show_subtitle = true;
		}
	}

	if (typeof fields.required === 'boolean') changes.required = fields.required;
	if (typeof fields.content === 'string' && fields.content.trim())
		changes.content = fields.content.trim();
	if (fields.max !== undefined) {
		if (typeof fields.max !== 'number' || !Number.isInteger(fields.max) || fields.max < 1)
			throw new NodeOperationError(this.getNode(), 'Scale Maximum must be a positive integer');
		changes.max = fields.max;
	}

	// File and appointment settings. `availability` is replaced as a whole, so
	// it is built from every availability field the author added and the rest
	// take their defaults — the field descriptions say so.
	Object.assign(
		changes,
		questionSettingsFrom(fields, (message, description) => {
			throw new NodeOperationError(this.getNode(), 'Invalid question setting', { message, description });
		}),
	);

	// Quiz scoring and the result display, as partial patches the API merges
	// into what is stored. Correct Answers is a row field rather than one of
	// Update Fields: its dropdown needs the row's question, and n8n resolves
	// `&questionId` only between siblings of one row.
	Object.assign(
		changes,
		scoringPatchFromFields(this, fields, this.getNodeParameter('correctOptionIds', []), this.getNodeParameter('correctOrder', {})),
	);

	if (Object.keys(changes).length === 0) {
		throw new NodeOperationError(this.getNode(), 'Nothing to change', {
			message: 'Add at least one field to change under Update Fields',
		});
	}

	return withQuestionOperation(requestOptions, {
		op: 'update',
		question_id: requireId.call(this, 'questionId', 'a question'),
		changes,
	});
};

/** Put one `option_operations` entry on the body, naming the list only when it is not the default. */
function withOptionOperation(
	this: IExecuteSingleFunctions,
	requestOptions: IHttpRequestOptions,
	operation: IDataObject,
): IHttpRequestOptions {
	const field = String(this.getNodeParameter('field', 'options') ?? 'options');
	// Left off when it is the default, so the request says only what the author chose.
	if (field.length > 0 && field !== 'options') operation.field = field;

	requestOptions.body = {
		...((requestOptions.body as IDataObject) ?? {}),
		mode: 'manual',
		option_operations: [operation],
	};
	return requestOptions;
}

/** Read a required identifier, refusing an empty one in the form's own words. */
function requireId(this: IExecuteSingleFunctions, name: string, subject: string): string {
	const value = String(this.getNodeParameter(name, '') ?? '').trim();
	if (value.length === 0) {
		throw new NodeOperationError(this.getNode(), `No ${subject} chosen`, {
			message: `Choose ${subject}, or check the expression this field takes its value from — it produced nothing`,
		});
	}
	return value;
}

/**
 * Rename an option, keeping its identity.
 *
 * Which is the whole reason to rename rather than delete and re-add: responses
 * that named this option, logic rules that test for it and translations of it
 * all stay attached. What does *not* follow is the translated label — those are
 * keyed by option id, so every other language keeps the old wording until it is
 * translated again, and the field description says so.
 */
export const buildOptionRenameIntoBody: PreSendAction = async function (
	this: IExecuteSingleFunctions,
	requestOptions: IHttpRequestOptions,
): Promise<IHttpRequestOptions> {
	const operation: IDataObject = {
		op: 'rename',
		question_id: requireId.call(this, 'questionId', 'a question'),
		option_id: requireId.call(this, 'optionId', 'an answer option'),
		label: requireId.call(this, 'label', 'the new wording'),
	};

	const imageUrl = String(this.getNodeParameter('imageUrl', '') ?? '').trim();
	if (imageUrl.length > 0) operation.image_url = imageUrl;

	return withOptionOperation.call(this, requestOptions, operation);
};

export const buildOptionDeleteIntoBody: PreSendAction = async function (
	this: IExecuteSingleFunctions,
	requestOptions: IHttpRequestOptions,
): Promise<IHttpRequestOptions> {
	return withOptionOperation.call(this, requestOptions, {
		op: 'delete',
		question_id: requireId.call(this, 'questionId', 'a question'),
		option_id: requireId.call(this, 'optionId', 'an answer option'),
	});
};

const ACTIONS_NEEDING_TARGET = new Set(['skip-to', 'show-question', 'hide-question']);
const EQUALITY_CONDITIONS = new Set(['equals', 'not-equals']);

const asStringList = (value: unknown): string[] =>
	(Array.isArray(value) ? value : [value])
		.filter((entry): entry is string => typeof entry === 'string' && entry.trim().length > 0)
		.map((entry) => entry.trim());

/**
 * Build one rule with an exclusive source. URL comparisons keep literal values
 * separate from answer option identifiers, and presence checks (a question is
 * answered, a URL parameter is set) always send [].
 */
export const buildLogicRuleAddIntoBody: PreSendAction = async function (
	this: IExecuteSingleFunctions,
	requestOptions: IHttpRequestOptions,
): Promise<IHttpRequestOptions> {
	const isUrl = this.getNodeParameter('sourceType', 'question') === 'url';
	const questionId = isUrl ? undefined : requireId.call(this, 'questionId', 'a question to watch');
	const urlParam = isUrl
		? requireId.call(this, 'urlParam', 'a configured URL parameter')
		: undefined;
	const condition = String(this.getNodeParameter('condition', 'equals') ?? 'equals');
	const action = String(this.getNodeParameter('action', 'show-question') ?? 'show-question');

	const presence = ['is-set', 'is-not-set'].includes(condition);
	const rawUrlValues = this.getNodeParameter('urlValues', '');
	const values = presence
		? []
		: isUrl
			? (Array.isArray(rawUrlValues) ? rawUrlValues : [rawUrlValues]).filter(
					(value): value is string => typeof value === 'string' && value.length > 0,
				)
			: EQUALITY_CONDITIONS.has(condition)
				? [
						...asStringList(this.getNodeParameter('optionValues', [])),
						...asStringList(this.getNodeParameter('value', '')),
					]
				: asStringList(this.getNodeParameter('value', ''));

	if (!presence && values.length === 0) {
		throw new NodeOperationError(this.getNode(), 'No value to compare against', {
			message: EQUALITY_CONDITIONS.has(condition)
				? 'Choose at least one answer, or type one in Other Value'
				: 'Fill in the value to compare against',
			description: EQUALITY_CONDITIONS.has(condition)
				? 'A yes-no question compares against true or false, and a rating or scale against the number itself — those have no answer list to choose from.'
				: undefined,
		});
	}

	const rule: IDataObject = {
		...(isUrl ? { url_param: urlParam } : { question_id: questionId }),
		condition,
		values,
		action,
	};
	if (['show-page', 'hide-page'].includes(action))
		rule.target_page_id = requireId.call(this, 'targetPageId', 'the page this rule acts on');

	if (ACTIONS_NEEDING_TARGET.has(action)) {
		const target = requireId.call(this, 'targetQuestionId', 'the question this rule acts on');
		if (target === questionId) {
			throw new NodeOperationError(this.getNode(), 'Rule points at itself', {
				message: 'A rule cannot act on the question it watches',
			});
		}
		rule.target_question_id = target;
	}

	requestOptions.body = {
		...((requestOptions.body as IDataObject) ?? {}),
		mode: 'manual',
		logic_rule_operations: [{ op: 'add', rule }],
	};
	return requestOptions;
};

export const buildLogicRuleDeleteIntoBody: PreSendAction = async function (
	this: IExecuteSingleFunctions,
	requestOptions: IHttpRequestOptions,
): Promise<IHttpRequestOptions> {
	requestOptions.body = {
		...((requestOptions.body as IDataObject) ?? {}),
		mode: 'manual',
		logic_rule_operations: [
			{ op: 'delete', rule_id: requireId.call(this, 'ruleId', 'a logic rule') },
		],
	};
	return requestOptions;
};

/** Collect the filled-in text fields of a translation, keeping their API spelling. */
function translationText(collected: unknown, fields: Array<[string, string]>): IDataObject {
	const source = (
		collected !== null && typeof collected === 'object' && !Array.isArray(collected) ? collected : {}
	) as IDataObject;
	const patch: IDataObject = {};

	for (const [name, apiKey] of fields) {
		const value = source[name];
		if (typeof value === 'string' && value.trim().length > 0) patch[apiKey] = value.trim();
	}

	return patch;
}

/**
 * Write the survey's own copy for one language.
 *
 * `status` travels with every write and is asked for rather than defaulted.
 * Omitted, the platform records the text as **reviewed**, on the reasonable
 * assumption that whoever typed it read it — and the likeliest workflow here is
 * a translation service feeding empirio.ai, for which that is wrong every run.
 */
export const buildSurveyTranslationIntoBody: PreSendAction = async function (
	this: IExecuteSingleFunctions,
	requestOptions: IHttpRequestOptions,
): Promise<IHttpRequestOptions> {
	const locale = requireId.call(this, 'locale', 'a language');

	const text = (this.getNodeParameter('text', {}) ?? {}) as IDataObject;
	const patch = translationText(text, [['title', 'title']]);

	const welcomePage = translationText(text.welcomePage, [
		['title', 'title'],
		['description', 'description'],
	]);
	if (Object.keys(welcomePage).length > 0) patch.welcome_page = welcomePage;

	const endPage = translationText(text.endPage, [
		['title', 'title'],
		['description', 'description'],
		['customButtonText', 'custom_button_text'],
	]);
	if (Object.keys(endPage).length > 0) patch.end_page = endPage;

	// A blank text leaves the stored one alone, so removing this language's own
	// confirmation texts is a switch of its own; `""` removes them.
	const removeConfirmation = (text.confirmation as IDataObject | undefined)?.removeOwnTexts === true;
	const confirmation = removeConfirmation
		? { subject: '', body: '' }
		: translationText(text.confirmation, [
				['subject', 'subject'],
				['body', 'body'],
			]);
	if (Object.keys(confirmation).length > 0) patch.confirmation = confirmation;

	if (Object.keys(patch).length === 0) {
		throw new NodeOperationError(this.getNode(), 'Nothing to translate', {
			message: 'Add at least one piece of text to translate',
		});
	}

	// A removal alone writes no text, so it makes no claim about where a text came from.
	if (Object.keys(patch).some((key) => key !== 'confirmation' || !removeConfirmation)) {
		patch.status = String(this.getNodeParameter('status', 'ai_generated') ?? 'ai_generated');
	}

	requestOptions.body = {
		...((requestOptions.body as IDataObject) ?? {}),
		mode: 'manual',
		translations: { metadata: { [locale]: patch } },
	};
	return requestOptions;
};

/**
 * Write one question's copy for one language, answer labels included.
 *
 * The labels are a repeatable (option, translation) row rather than two
 * parallel lists, because the API keys them by option id — parallel lists pair
 * by position, and the first reorder gives the wrong option the wrong wording,
 * silently.
 */
export const buildQuestionTranslationIntoBody: PreSendAction = async function (
	this: IExecuteSingleFunctions,
	requestOptions: IHttpRequestOptions,
): Promise<IHttpRequestOptions> {
	const locale = requireId.call(this, 'locale', 'a language');
	const questionId = requireId.call(this, 'questionId', 'a question');

	const patch = translationText(this.getNodeParameter('text', {}), [
		['question', 'question'],
		['subtitle', 'subtitle'],
		['content', 'content'],
	]);

	const raw = (this.getNodeParameter('optionLabels', {}) ?? {}) as IDataObject;
	const rows = Array.isArray(raw.label) ? (raw.label as IDataObject[]) : [];
	const options: IDataObject = Object.create(null);

	rows.forEach((row, index) => {
		const optionId = String(row.optionId ?? '').trim();
		const label = String(row.label ?? '').trim();

		// Either half alone is meaningless: an id with no wording writes an empty
		// label over a good one, and wording with no id has nothing to attach to.
		if (optionId.length === 0 && label.length === 0) return;
		if (optionId.length === 0 || label.length === 0) {
			throw new NodeOperationError(this.getNode(), 'Incomplete answer translation', {
				message: `Answer ${index + 1} needs both the option and its translation`,
			});
		}
		if (Object.prototype.hasOwnProperty.call(options, optionId) && options[optionId] !== label) {
			throw new NodeOperationError(
				this.getNode(),
				'Conflicting translations for the same answer option',
			);
		}
		options[optionId] = label;
	});

	if (Object.keys(options).length > 0) patch.options = options;

	if (Object.keys(patch).length === 0) {
		throw new NodeOperationError(this.getNode(), 'Nothing to translate', {
			message: 'Add the question text, a subtitle, or at least one answer',
		});
	}

	patch.status = String(this.getNodeParameter('status', 'ai_generated') ?? 'ai_generated');

	requestOptions.body = {
		...((requestOptions.body as IDataObject) ?? {}),
		mode: 'manual',
		translations: { questions: { [locale]: { [questionId]: patch } } },
	};
	return requestOptions;
};

export const buildOptionAddIntoBody: PreSendAction = async function (
	this: IExecuteSingleFunctions,
	requestOptions: IHttpRequestOptions,
): Promise<IHttpRequestOptions> {
	const label = String(this.getNodeParameter('label', '') ?? '').trim();
	if (label.length === 0) {
		throw new NodeOperationError(this.getNode(), 'No answer option', {
			message: 'Fill in the answer option to add',
		});
	}

	const operation: IDataObject = {
		op: 'add',
		question_id: requireId.call(this, 'questionId', 'a question'),
		label,
	};

	const imageUrl = String(this.getNodeParameter('imageUrl', '') ?? '').trim();
	if (imageUrl.length > 0) operation.image_url = imageUrl;

	// Through the shared helper, so the *Which List* selector reaches the request
	// here as it does on rename and delete. It did not, and the form offered the
	// choice for every option change — an author picking Matrix Rows on an add had
	// their option written to `options` instead, silently on a choice question
	// and refused by name on a matrix one.
	return withOptionOperation.call(this, requestOptions, operation);
};
