// The bodies of the Settings tab's cards: each card becomes its `settings.<card>` object in
// the API's names (Mode: `settings.mode` with `survey_mode`, `quiz`, `live`; Participation:
// `settings.participation` with `schedule`, `response_limit`, `once_per_browser`; Language:
// `settings.language`; Notifications: `settings.notifications` with `new_response` and
// `confirmation`; URL Parameters: `settings.url_params.incoming` and `.outgoing`), and
// question positions of a create become refs. The cards themselves are declared in
// ModeSettings.ts, each object of the API as a collection of the same name in camelCase. A
// dependent field is read only while its parent's evaluated value shows it.
import {
	NodeOperationError,
	type IDataObject,
	type IExecuteSingleFunctions,
	type IHttpRequestOptions,
	type PreSendAction,
} from 'n8n-workflow';

import { describeValue, readInstant } from '../shared/parameters';
import { URL_PARAMETER_NAME } from './ResponseMetadata';
import { shownFor } from './SurveyTabs';

/** Create names questions by position, Update picks them from the draft. See ModeSettings.ts. */
export type ModeSettingsVariant = 'create' | 'update';
type Variant = ModeSettingsVariant;

type Fail = (message: string, description?: string) => never;

/**
 * Name the question at a 1-based position of this create request, giving it a
 * `ref` if it has none, and return that ref.
 *
 * The question list is already on the body: `buildQuestionsIntoBody` runs on
 * Questions, which comes before Additional Fields. A ref the question already
 * carries (from Questions JSON) is reused. Two settings that point at the same
 * question get the same ref, because the second finds the first one's.
 */
function questionRefAt(
	requestOptions: IHttpRequestOptions,
	position: unknown,
	label: string,
	fail: Fail,
	expectedType?: string,
): string {
	const body = (requestOptions.body ?? {}) as IDataObject;
	const questions = body.questions;
	if (!Array.isArray(questions) || questions.length === 0) {
		fail(
			`${label} points at a question by position, but this request has no question list`,
			'Positions work with Mode "Manual" and Questions "Builder" or "JSON". For a survey from a prompt, set this afterwards with Survey → Update, which offers the questions in a dropdown.',
		);
	}
	const list = questions as unknown[];
	const index = typeof position === 'string' ? Number(position) : position;
	if (typeof index !== 'number' || !Number.isInteger(index) || index < 1 || index > list.length) {
		fail(
			`${label} is ${describeValue(position)}, but the question list has questions 1 to ${list.length}`,
		);
	}
	const question = list[(index as number) - 1];
	if (typeof question !== 'object' || question === null || Array.isArray(question)) {
		fail(`${label}: question ${String(index)} is not a question object`);
	}
	const record = question as IDataObject;
	if (expectedType && typeof record.type === 'string' && record.type !== expectedType) {
		fail(
			`${label} points at question ${String(index)}, which is a ${record.type} question, not an ${expectedType} question`,
		);
	}
	if (typeof record.ref === 'string' && record.ref.trim().length > 0) return record.ref;

	const taken = new Set(
		list
			.map((entry) => (entry as IDataObject | null)?.ref)
			.filter((ref) => typeof ref === 'string'),
	);
	let ref = `question-${String(index)}`;
	while (taken.has(ref)) ref = `${ref}-n8n`;

	// Copied rather than changed in place: a JSON question list can be the very
	// object an expression read from an earlier node's item.
	const copy = [...list];
	copy[(index as number) - 1] = { ...record, ref };
	requestOptions.body = { ...body, questions: copy };
	return ref;
}

function text(value: unknown): string | undefined {
	if (typeof value !== 'string') return undefined;
	const trimmed = value.trim();
	return trimmed.length > 0 ? trimmed : undefined;
}

function wholeNumber(value: unknown, label: string, min: number, max: number, fail: Fail): number {
	const number = typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
	if (typeof number !== 'number' || !Number.isInteger(number) || number < min || number > max) {
		fail(`"${label}" has to be a whole number from ${min} to ${max}, not ${describeValue(value)}`);
	}
	return number as number;
}

function rowsOf(value: unknown): IDataObject[] {
	const rows = (value as IDataObject | undefined)?.parameter;
	return Array.isArray(rows) ? (rows as IDataObject[]) : [];
}

function parameterName(row: IDataObject, group: string, index: number, fail: Fail): string {
	const name = String(row.name ?? '').trim();
	if (!URL_PARAMETER_NAME.test(name)) {
		fail(
			`${group}: parameter ${index + 1} has the name ${describeValue(name)}`,
			'A parameter name starts with a letter and has up to 64 letters, digits or underscores.',
		);
	}
	return name;
}

const TIME_LIMIT_PRESETS = ['300', '600', '900'];
// Keep Current (`''`) is no mode of its own: it keeps both the quiz and the live options.
export const MODES = ['survey', 'quiz', 'live'];
export const ON_OFF = [true, false];
export const OUTGOING_ACTIONS = ['none', 'redirect', 'own_button'];

/**
 * A time limit choice and its minutes, read together: No Time Limit is `null`,
 * a preset its seconds, Custom the minutes in seconds. Minutes without a choice
 * count as Custom.
 */
function durationSeconds(
	group: IDataObject,
	choiceField: string,
	minutesField: string,
	[choiceLabel, minutesLabel]: [string, string],
	fail: Fail,
): number | null | undefined {
	const choice = group[choiceField];
	if (choice === 'none') return null;
	if (typeof choice === 'string' && TIME_LIMIT_PRESETS.includes(choice)) return Number(choice);
	if (choice === 'custom' || group[minutesField] !== undefined) {
		if (group[minutesField] === undefined) {
			fail(`"${choiceLabel}" is Custom, so add "${minutesLabel}"`);
		}
		return wholeNumber(group[minutesField], minutesLabel, 1, 1440, fail) * 60;
	}
	if (choice !== undefined) {
		fail(
			`"${choiceLabel}" has to be "No Time Limit", "5 Minutes", "10 Minutes", "15 Minutes" or "Custom", not ${describeValue(choice)}`,
		);
	}
	return undefined;
}

/** An on/off field, `undefined` when the author did not add it. */
function toggle(group: IDataObject, field: string, label: string, fail: Fail): boolean | undefined {
	const value = group[field];
	if (value === undefined) return undefined;
	if (typeof value === 'boolean') return value;
	return fail(`"${label}" has to be on or off, not ${describeValue(value)}`);
}

/**
 * A run instant: blank says nothing, the literal `null` or a null expression
 * removes it, anything else is a date and time read by `readInstant` (a picked
 * time in the workflow's time zone).
 */
function instant(context: IExecuteSingleFunctions, value: unknown, label: string): string | null | undefined {
	if (value === null || (typeof value === 'string' && value.trim() === 'null')) return null;
	return readInstant(context, value, label, { dates: false });
}

function nonEmpty(section: IDataObject): IDataObject | undefined {
	return Object.keys(section).length > 0 ? section : undefined;
}

/** A collection inside a card, `{}` when the author did not add it. */
function sub(group: IDataObject, name: string, label: string, fail: Fail): IDataObject {
	const value = group[name];
	if (value === undefined || value === null) return {};
	if (typeof value !== 'object' || Array.isArray(value)) {
		return fail(`"${label}" has to be a collection of fields, not ${describeValue(value)}`);
	}
	return value as IDataObject;
}

/**
 * Mode: `survey_mode`, and the `quiz` and `live` sections from their
 * collections, each read only while the survey mode shows it.
 */
function modeCard(group: IDataObject, variant: Variant, fail: Fail): IDataObject {
	const out: IDataObject = {};
	const surveyMode = text(group.surveyMode);
	if (surveyMode) out.survey_mode = surveyMode;
	// Keep Current (`''`, read as `undefined`) shows both on Update.
	return {
		...out,
		quiz: shownFor(variant, surveyMode, ['quiz'], MODES)
			? quizOptions(sub(group, 'quiz', 'Quiz', fail), variant, fail)
			: undefined,
		live: shownFor(variant, surveyMode, ['live'], MODES)
			? liveOptions(sub(group, 'live', 'Live Poll', fail), fail)
			: undefined,
	};
}

/** The Quiz collection of the Mode card. */
function quizOptions(group: IDataObject, variant: Variant, fail: Fail): IDataObject | undefined {
	const quiz: IDataObject = {};
	const timeLimit = durationSeconds(group, 'timeLimitSeconds', 'timeLimitMinutes', ['Time Limit', 'Time Limit (Minutes)'], fail);
	if (timeLimit !== undefined) quiz.time_limit_seconds = timeLimit;
	if (group.reveal !== undefined) {
		if (!['per_question', 'end', 'none'].includes(String(group.reveal))) {
			fail(`"Show Feedback" has to be "After Each Question", "At the End" or "Never", not ${describeValue(group.reveal)}`);
		}
		// Never is the API's pair `end` without solutions, as the web UI stores it.
		quiz.reveal = group.reveal === 'none' ? 'end' : group.reveal;
		quiz.show_solutions = group.reveal !== 'none';
	}
	const showScore = toggle(group, 'showScore', 'Show Score', fail);
	if (showScore !== undefined) quiz.show_score = showScore;
	const removed =
		variant === 'update' && toggle(group, 'removePassThreshold', 'Remove Passing Threshold', fail) === true;
	if (removed) {
		quiz.pass_threshold = null;
	} else if (group.passThreshold !== undefined) {
		const mark = typeof group.passThreshold === 'string' ? Number(group.passThreshold) : group.passThreshold;
		if (typeof mark !== 'number' || !Number.isFinite(mark) || mark < 0 || mark > 100) {
			fail(`"Passing Threshold (%)" has to be a number from 0 to 100, not ${describeValue(group.passThreshold)}`);
		}
		quiz.pass_threshold = mark;
	}
	// The pass texts show under a passing threshold. On Update one may be stored,
	// so they hide only while Remove Passing Threshold is on; a new survey has
	// none, so they need the threshold beside them.
	const passTexts = { passed_text: text(group.passedText), failed_text: text(group.failedText) };
	if (!removed && (passTexts.passed_text || passTexts.failed_text)) {
		if (variant === 'create' && quiz.pass_threshold === undefined) {
			fail(
				'"Text When Passed" and "Text When Not Passed" need "Passing Threshold (%)"',
				'A quiz has a passed or failed result only with a passing threshold. Add the threshold, or leave the texts out.',
			);
		}
		Object.assign(quiz, passTexts);
	}
	return nonEmpty(quiz);
}

/** The Live Poll collection of the Mode card. */
function liveOptions(group: IDataObject, fail: Fail): IDataObject | undefined {
	const live: IDataObject = {};
	const duration = durationSeconds(group, 'durationSeconds', 'durationMinutes', ['Session Time Limit', 'Session Time Limit (Minutes)'], fail);
	if (duration !== undefined) live.duration_seconds = duration;
	for (const [field, key, label] of [
		['showRoomCode', 'show_room_code', 'Show Room Code in the Presentation'],
		['presentationBeforeParticipation', 'presentation_before_participation', 'Show Presentation Before Participation'],
		['presentationAfterParticipation', 'presentation_after_participation', 'Show Presentation After Participation'],
	]) {
		const value = toggle(group, field, label, fail);
		if (value !== undefined) live[key] = value;
	}
	return nonEmpty(live);
}

/**
 * Participation: `schedule`, `response_limit` and `once_per_browser`, each from
 * its collection. A switch turned off hides its fields, so they are not read.
 * On Create it sends nothing: a new survey starts without a run window and a
 * response limit, and a limit needs its maximum there.
 */
function participationCard(
	context: IExecuteSingleFunctions,
	group: IDataObject,
	variant: Variant,
	fail: Fail,
): IDataObject | undefined {
	const out: IDataObject = {};
	const schedule = sub(group, 'schedule', 'Schedule', fail);
	const scheduled = toggle(schedule, 'enabled', 'Set Duration', fail);
	if (scheduled === false) {
		if (variant === 'update') out.schedule = { start_at: null, end_at: null };
	} else if (shownFor(variant, scheduled, [true], ON_OFF)) {
		const start = instant(context, schedule.startAt, 'Start Date & Time');
		const end = instant(context, schedule.endAt, 'End Date & Time');
		if (start !== undefined || end !== undefined) {
			out.schedule = {
				...(start === undefined ? {} : { start_at: start }),
				...(end === undefined ? {} : { end_at: end }),
			};
		}
	}

	const responseLimit = sub(group, 'responseLimit', 'Response Limit', fail);
	const limited = toggle(responseLimit, 'enabled', 'Limit Number of Responses', fail);
	if (limited === false) {
		if (variant === 'update') out.response_limit = { enabled: false };
	} else if (shownFor(variant, limited, [true], ON_OFF)) {
		const limit: IDataObject = {};
		if (limited === true) limit.enabled = true;
		if (responseLimit.maxResponses !== undefined) {
			limit.limit = wholeNumber(responseLimit.maxResponses, 'Maximum', 1, 1000000000, fail);
		}
		if (text(responseLimit.closedText)) limit.closed_text = text(responseLimit.closedText);
		if (variant === 'create' && Object.keys(limit).length > 0 && limit.limit === undefined) {
			fail(
				'Limit Number of Responses needs "Maximum"',
				'Add the number of completed responses after which the survey closes.',
			);
		}
		if (Object.keys(limit).length > 0) out.response_limit = limit;
	}

	const oncePerBrowser = toggle(
		sub(group, 'oncePerBrowser', 'Once per Browser', fail),
		'enabled',
		'One Response per Browser',
		fail,
	);
	if (oncePerBrowser !== undefined) out.once_per_browser = { enabled: oncePerBrowser };
	return nonEmpty(out);
}

/**
 * Language: `master_locale`, `multi_language_enabled` and, while Multi-Language
 * shows them, the `additional_locales`. An empty list is an answer: it removes
 * every further language.
 */
function languageCard(group: IDataObject, variant: Variant, fail: Fail): IDataObject | undefined {
	const out: IDataObject = {};
	const master = text(group.masterLocale);
	if (master) out.master_locale = master;
	const multi = toggle(group, 'multiLanguageEnabled', 'Multi-Language', fail);
	if (multi !== undefined) out.multi_language_enabled = multi;
	if (group.additionalLocales !== undefined && shownFor(variant, multi, [true], ON_OFF)) {
		const locales = Array.isArray(group.additionalLocales)
			? group.additionalLocales
			: String(group.additionalLocales).split(',');
		out.additional_locales = [...new Set(locales.map((locale) => String(locale).trim()).filter(Boolean))];
	}
	return nonEmpty(out);
}

/**
 * Notifications: the team's `new_response` and the participants'
 * `confirmation`, each from its collection. A confirmation turned off on
 * Create sends nothing, as a new survey has none and the API needs its email question.
 */
function notificationsCard(
	group: IDataObject,
	variant: Variant,
	requestOptions: IHttpRequestOptions,
	fail: Fail,
): IDataObject | undefined {
	const newResponse = sub(group, 'newResponse', 'New Response', fail);
	const team: IDataObject = {};
	const notify = toggle(newResponse, 'enabled', 'New Response', fail);
	if (notify !== undefined) team.enabled = notify;
	if (shownFor(variant, notify, [true], ON_OFF)) {
		if (newResponse.frequency !== undefined) team.frequency = newResponse.frequency;
		if (newResponse.recipientUserIds !== undefined) {
			const recipients = Array.isArray(newResponse.recipientUserIds)
				? newResponse.recipientUserIds
				: String(newResponse.recipientUserIds).split(',');
			team.recipient_user_ids = [
				...new Set(recipients.map((entry) => String(entry).trim()).filter(Boolean)),
			];
		}
	}

	const fields = sub(group, 'confirmation', 'Confirmation to Participants', fail);
	const confirmation: IDataObject = {};
	const confirm = toggle(fields, 'enabled', 'Confirmation to Participants', fail);
	if (confirm === false) {
		if (variant === 'update') confirmation.enabled = false;
	} else if (shownFor(variant, confirm, [true], ON_OFF)) {
		if (confirm === true) confirmation.enabled = true;
		if (variant === 'create') {
			if (fields.emailQuestionPosition !== undefined) {
				confirmation.email_question_id = questionRefAt(
					requestOptions,
					fields.emailQuestionPosition,
					'Confirmation to Participants',
					fail,
					'email',
				);
			}
		} else if (text(fields.emailQuestionId)) {
			confirmation.email_question_id = text(fields.emailQuestionId);
		}
		// A blank text keeps the stored one on Update, so the standard texts are a switch there;
		// on Create a blank text is the standard text.
		const standard =
			variant === 'update' && toggle(fields, 'useStandardText', 'Use the Standard Text', fail) === true;
		if (standard) {
			confirmation.subject = '';
			confirmation.body = '';
		} else {
			if (text(fields.subject)) confirmation.subject = text(fields.subject);
			if (text(fields.body)) confirmation.body = text(fields.body);
		}
		if (variant === 'create' && Object.keys(confirmation).length > 0 && confirmation.email_question_id === undefined) {
			fail(
				'Confirmation to Participants needs "Email Question Position"',
				'A new confirmation email needs the email question.',
			);
		}
	}
	const card = { new_response: nonEmpty(team), confirmation: nonEmpty(confirmation) };
	return card.new_response || card.confirmation ? card : undefined;
}

function incomingParameters(
	value: unknown,
	variant: Variant,
	requestOptions: IHttpRequestOptions,
	fail: Fail,
): IDataObject[] {
	const rows = rowsOf(value);
	if (rows.length > 20) fail(`Incoming Parameters holds ${rows.length} parameters. At most 20 fit.`);
	return rows.map((row, index) => {
		const entry: IDataObject = { name: parameterName(row, 'Incoming Parameters', index, fail) };
		const use = row.use ?? 'store';
		if (use === 'store') return entry;
		if (use !== 'prefill') {
			fail(
				`URL parameter "${String(entry.name)}": "Use" has to be "Save Parameter" or "Prefill Question", not ${describeValue(use)}`,
			);
		}
		const position = row.questionPosition;
		if (variant === 'create' && position !== undefined && position !== '') {
			entry.question_id = questionRefAt(requestOptions, position, `URL parameter "${String(entry.name)}"`, fail);
		} else if (variant === 'update' && text(row.questionId)) {
			entry.question_id = text(row.questionId);
		}
		if (entry.question_id === undefined) {
			fail(
				`URL parameter "${String(entry.name)}" prefills a question, but names none`,
				variant === 'create'
					? 'Set "Question Position", or set "Use" to "Save Parameter".'
					: 'Choose the question under "Question Name or ID", or set "Use" to "Save Parameter".',
			);
		}
		const hide = row.hideWhenPrefilled;
		if (hide !== undefined && typeof hide !== 'boolean') {
			fail(
				`URL parameter "${String(entry.name)}": "Hide Question" has to be on or off, not ${describeValue(hide)}`,
			);
		}
		// Sent only when on: off is the API's default, which drops it.
		if (hide === true) entry.hide_when_prefilled = true;
		return entry;
	});
}

function outgoingParameters(
	value: unknown,
	variant: Variant,
	requestOptions: IHttpRequestOptions,
	fail: Fail,
): IDataObject[] {
	const rows = rowsOf(value);
	if (rows.length > 20) fail(`Outgoing Parameters holds ${rows.length} parameters. At most 20 fit.`);
	return rows.map((row, index) => {
		const name = parameterName(row, 'Outgoing Parameters', index, fail);
		const source = row.source ?? 'url_param';
		if (source === 'url_param') {
			const captured = text(row.urlParameter);
			if (!captured || !URL_PARAMETER_NAME.test(captured)) {
				fail(
					`Outgoing parameter "${name}" needs the name of a captured URL parameter, not ${describeValue(row.urlParameter)}`,
				);
			}
			return { name, source, source_id: captured };
		}
		if (source === 'quiz_result') {
			const quizValue = row.quizValue ?? 'passed';
			if (!['passed', 'score', 'percentage'].includes(String(quizValue))) {
				fail(
					`Outgoing parameter "${name}": "Quiz Value" has to be "Passed (1 or 0)", "Points" or "Percentage", not ${describeValue(quizValue)}`,
				);
			}
			return { name, source, source_id: String(quizValue) };
		}
		if (source !== 'answer' && source !== 'quiz_correct') {
			fail(
				`Outgoing parameter "${name}": "Source" has to be "URL Parameter", "Answer", "Quiz Result" or "Quiz Question Answered Correctly", not ${describeValue(source)}`,
			);
		}
		const sourceId =
			variant === 'create'
				? questionRefAt(requestOptions, row.questionPosition, `Outgoing parameter "${name}"`, fail)
				: text(row.question);
		if (!sourceId) fail(`Outgoing parameter "${name}" needs its question`);
		return { name, source, source_id: sourceId };
	});
}

/** URL Parameters: `url_params.incoming` from the Incoming collection, `url_params.outgoing` from the Outgoing one. */
function urlParamsCard(
	group: IDataObject,
	variant: Variant,
	requestOptions: IHttpRequestOptions,
	fail: Fail,
): IDataObject | undefined {
	const incomingFields = sub(group, 'incoming', 'Incoming', fail);
	const incoming: IDataObject = {};
	if (incomingFields.parameters !== undefined) {
		incoming.parameters = incomingParameters(incomingFields.parameters, variant, requestOptions, fail);
	}
	const outgoingFields = sub(group, 'outgoing', 'Outgoing', fail);
	const outgoing: IDataObject = {};
	const action = outgoingFields.action;
	if (action !== undefined) {
		if (!OUTGOING_ACTIONS.includes(String(action))) {
			fail(
				`"Target Address After Submitting" has to be "Off", "Automatic Redirect" or "Your Own Button", not ${describeValue(action)}`,
			);
		}
		outgoing.action = action;
	}
	// Off hides the address, the delay and the parameters, so they are not read.
	if (shownFor(variant, action, ['redirect', 'own_button'], OUTGOING_ACTIONS)) {
		if (text(outgoingFields.url)) outgoing.url = text(outgoingFields.url);
		if (outgoingFields.parameters !== undefined) {
			outgoing.parameters = outgoingParameters(outgoingFields.parameters, variant, requestOptions, fail);
		}
	}
	if (outgoingFields.delaySeconds !== undefined && shownFor(variant, action, ['redirect'], OUTGOING_ACTIONS)) {
		outgoing.delay_seconds = wholeNumber(outgoingFields.delaySeconds, 'Redirect After (Seconds)', 0, 30, fail);
	}
	const urlParams = { incoming: nonEmpty(incoming), outgoing: nonEmpty(outgoing) };
	return urlParams.incoming || urlParams.outgoing ? urlParams : undefined;
}

/** The `settings` key each card of the Settings tab writes. */
const CARD_KEYS: Record<string, string> = {
	mode: 'mode',
	participation: 'participation',
	language: 'language',
	notifications: 'notifications',
	urlParams: 'url_params',
};

/** Build one card's settings object, in the API's names; `undefined` when it holds nothing. */
function buildCard(
	context: IExecuteSingleFunctions,
	card: string,
	group: IDataObject,
	variant: Variant,
	requestOptions: IHttpRequestOptions,
	fail: Fail,
): IDataObject | undefined {
	switch (card) {
		case 'mode':
			return modeCard(group, variant, fail);
		case 'participation':
			return participationCard(context, group, variant, fail);
		case 'language':
			return languageCard(group, variant, fail);
		case 'notifications':
			return notificationsCard(group, variant, requestOptions, fail);
		case 'urlParams':
			return urlParamsCard(group, variant, requestOptions, fail);
		default:
			return undefined;
	}
}

/** Drop `undefined` members and the objects they leave empty, recursively. */
function defined(value: IDataObject): IDataObject {
	const out: IDataObject = {};
	for (const [key, entry] of Object.entries(value)) {
		if (entry === undefined) continue;
		if (entry !== null && typeof entry === 'object' && !Array.isArray(entry)) {
			const inner = defined(entry as IDataObject);
			if (Object.keys(inner).length > 0) out[key] = inner;
		} else out[key] = entry;
	}
	return out;
}

/** Who writes the outgoing target: End Page → Settings, or Settings → URL Parameters. */
export type OutgoingWriter = 'endPage' | 'urlParams';

/** The fields of both cards that write one `settings.url_params.outgoing` key. */
const OUTGOING_FIELDS: Record<string, Record<OutgoingWriter, string>> = {
	action: {
		endPage: 'End Page → Settings → Button and Redirect',
		urlParams: 'Settings → URL Parameters → Outgoing → Target Address After Submitting',
	},
	url: {
		endPage: 'End Page → Settings → Target Address',
		urlParams: 'Settings → URL Parameters → Outgoing → Target Address',
	},
	delay_seconds: {
		endPage: 'End Page → Settings → Redirect After (Seconds)',
		urlParams: 'Settings → URL Parameters → Outgoing → Redirect After (Seconds)',
	},
};

/** Each card's name for an outgoing action. End Page → No Button sends none of them. */
const OUTGOING_CHOICES: Record<OutgoingWriter, Record<string, string>> = {
	endPage: { none: 'empirio.ai Button', own_button: 'Your Own Button', redirect: 'Redirect' },
	urlParams: { none: 'Off', redirect: 'Automatic Redirect', own_button: 'Your Own Button' },
};

function outgoingValue(writer: OutgoingWriter, key: string, value: unknown): string {
	const choice = key === 'action' ? OUTGOING_CHOICES[writer][String(value)] : undefined;
	return choice ? `"${choice}"` : describeValue(value);
}

/**
 * Merge a settings patch into the settings already on the body, object by
 * object. The values two cards write are the outgoing target, address and
 * delay (End Page → Settings and Settings → URL Parameters): two different
 * answers are refused, by the fields the author filled in, rather than one
 * dropped.
 */
export function mergeSettings(
	settings: IDataObject | undefined,
	patch: IDataObject,
	fail: Fail,
	writer: OutgoingWriter = 'urlParams',
	path = 'settings',
): IDataObject {
	const out: IDataObject = { ...(settings ?? {}) };
	for (const [key, value] of Object.entries(patch)) {
		const current = out[key];
		const here = `${path}.${key}`;
		if (
			value !== null &&
			typeof value === 'object' &&
			!Array.isArray(value) &&
			current !== null &&
			typeof current === 'object' &&
			!Array.isArray(current)
		) {
			out[key] = mergeSettings(current as IDataObject, value as IDataObject, fail, writer, here);
			continue;
		}
		const shared = path === 'settings.url_params.outgoing' ? OUTGOING_FIELDS[key] : undefined;
		if (shared && current !== undefined && current !== value) {
			const other: OutgoingWriter = writer === 'endPage' ? 'urlParams' : 'endPage';
			fail(
				`${shared[other]} is ${outgoingValue(other, key, current)}, but ${shared[writer]} is ${outgoingValue(writer, key, value)}`,
				'Both set where participants go after submitting. Fill in one of them, or the same value in both.',
			);
		}
		out[key] = value;
	}
	return out;
}

/**
 * Refuse what the end page and the outgoing target cannot be together, once
 * both cards are on the body: End Page → No Button beside a redirect or your
 * own button, and your own button with the end page off. On Create the API
 * needs the end page switched on in the same request for your own button, so
 * the button switches it on unless End Page is off; on an AI create that
 * joins the generated end page.
 */
export function checkOutgoingTarget(body: IDataObject, fail: Fail, newSurvey = false): void {
	const settings = body.settings as IDataObject | undefined;
	const action = ((settings?.url_params as IDataObject | undefined)?.outgoing as IDataObject | undefined)?.action;
	if (action !== 'redirect' && action !== 'own_button') return;
	const endPage = (body.end_page ?? {}) as IDataObject;
	if ((endPage.settings as IDataObject | undefined)?.hide_default_button === true) {
		fail(
			`End Page → Settings → Button and Redirect is "No Button", but Settings → URL Parameters → Outgoing → Target Address After Submitting is "${OUTGOING_CHOICES.urlParams[action]}"`,
			'Both set where participants go after submitting. Fill in one of them, or the same choice in both.',
		);
	}
	if (action !== 'own_button') return;
	if (endPage.enabled === false) {
		fail(
			'"Your Own Button" needs the end page',
			'End Page → End Page is off. Turn it on, or send participants on with a redirect.',
		);
	}
	if (newSurvey && endPage.enabled === undefined) body.end_page = { ...endPage, enabled: true };
}

/** The node error every settings refusal raises. */
export function settingsFailure(context: IExecuteSingleFunctions): Fail {
	return (message, description) => {
		throw new NodeOperationError(context.getNode(), 'Invalid survey setting', {
			message,
			description,
		});
	};
}

/**
 * Put one card of the Settings tab on the body, merged into whatever the
 * request already holds, including the other cards and what End Page → Settings
 * wrote into the outgoing target. One preSend per card, registered on that card
 * alone.
 */
export function setSettingsCardIntoBody(path: string, card: string, variant: Variant): PreSendAction {
	return async function (
		this: IExecuteSingleFunctions,
		requestOptions: IHttpRequestOptions,
	): Promise<IHttpRequestOptions> {
		const group = (this.getNodeParameter(path, {}) ?? {}) as IDataObject;
		if (typeof group !== 'object' || Object.keys(group).length === 0) return requestOptions;

		const fail = settingsFailure(this);
		const section = buildCard(this, card, group, variant, requestOptions, fail);
		const patch = defined({ [CARD_KEYS[card]]: section });
		if (Object.keys(patch).length === 0) return requestOptions;

		const body = (requestOptions.body as IDataObject) ?? {};
		const next: IDataObject = {
			...body,
			settings: mergeSettings(body.settings as IDataObject | undefined, patch, fail),
		};
		if (card === 'urlParams') checkOutgoingTarget(next, fail, variant === 'create');
		requestOptions.body = next;
		return requestOptions;
	};
}
