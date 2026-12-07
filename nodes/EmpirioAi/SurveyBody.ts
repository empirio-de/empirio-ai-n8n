// Survey create and update bodies: dotted body paths, survey ID and title checks, page sections and logo.
import {
	NodeOperationError,
	type IDataObject,
	type IExecuteSingleFunctions,
	type IHttpRequestOptions,
	type PreSendAction,
} from 'n8n-workflow';

import { readChoice, type ParameterContext } from '../shared/parameters';

/**
 * Write a value at a dotted body path (`appearance.branding.primary_color`),
 * beside what the objects on the way already hold. Those objects are copied,
 * not changed in place: one can be the very object an expression read.
 */
export function assign(body: IDataObject, path: string, value: unknown): void {
	const keys = path.split('.');
	let node = body;
	for (const key of keys.slice(0, -1)) {
		const next = node[key];
		node[key] = next !== null && typeof next === 'object' && !Array.isArray(next) ? { ...(next as IDataObject) } : {};
		node = node[key] as IDataObject;
	}
	node[keys[keys.length - 1]] = value as IDataObject;
}

/**
 * Refuse a request whose survey resource locator carries no ID.
 *
 * The ID is interpolated into the path, so an empty one leaves the request on
 * the collection route — and both halves of the API answer that, wrongly and
 * quietly. `PATCH /surveys/` collapses onto `/surveys`, which takes no PATCH
 * and reports "Method not allowed"; `GET /surveys/` is the survey *list*, so a
 * read meant for one survey comes back green with every survey the account
 * owns. Neither names the field that was empty.
 *
 * The locator's own `required: true` blocks the empty-field case before the
 * run, but it cannot see an expression that resolves to nothing. `={{ $json.survey_id }}`
 * against an item that carries no such key is the ordinary way to arrive here.
 *
 * Registered on the locator itself rather than per operation, so it covers
 * every operation the locator is displayed for and cannot fall out of step with
 * that list — `RoutingNode` skips the routing of a property that is not
 * displayed.
 */
export const requireSurveyId: PreSendAction = async function (
	this: IExecuteSingleFunctions,
	requestOptions: IHttpRequestOptions,
): Promise<IHttpRequestOptions> {
	checkSurveyIdParameter(this);
	return requestOptions;
};

/** The check behind {@link requireSurveyId}, also run by the Invitation → Create custom operation. */
export function checkSurveyIdParameter(context: ParameterContext): void {
	const raw = context.getNodeParameter('surveyId', '') as unknown;
	// A resource locator resolves to `{ mode, value }`; a workflow that stores
	// the parameter as a bare ID resolves to the string itself.
	const value =
		typeof raw === 'object' && raw !== null && 'value' in raw ? (raw as IDataObject).value : raw;

	const surveyId = String(value ?? '').trim();
	// `url` mode is *meant* to hold a full survey link: its `extractValue` regex
	// reduces it to the UUID before the request is built, so the separators in
	// it never reach the path. Only the modes that carry the ID itself are
	// checked below.
	const mode =
		typeof raw === 'object' && raw !== null && 'mode' in raw
			? String((raw as IDataObject).mode ?? '')
			: '';

	// A separator turns one parameter into two path segments, and the platform
	// cannot undo that: its proxy percent-decodes the path before any server
	// code runs, so `/surveys/<id>/responses` built from an ID of
	// "<id>/responses" is answered by the responses operation instead of the one
	// this node names. The node is the last place where the author's value and
	// the URL's structure are still separable. `%2F` is refused with it, for the
	// value that arrives already encoded.
	if (mode !== 'url' && (surveyId.includes('/') || /%2f/i.test(surveyId))) {
		throw new NodeOperationError(context.getNode(), 'Survey ID contains a path separator', {
			message: 'A survey ID is a single path segment',
			description:
				'The "Survey" field resolved to a value containing "/" or "%2F". The platform would read it as extra path segments and answer with a different operation than this node performs. Check the expression filling the field \u2014 a full URL belongs in the "By URL" mode, not the ID.',
		});
	}

	if (surveyId.length > 0) return;

	throw new NodeOperationError(context.getNode(), 'Survey is missing', {
		message: 'This operation needs a survey to act on',
		description:
			'The "Survey" field is empty, or the expression on it resolved to nothing. An empty ID would leave the request on `/surveys/` \u2014 the collection \u2014 which answers "Method not allowed" for a write and the whole survey list for a read, so nothing is sent. Pick a survey, or check the expression filling the field.',
	});
}

/**
 * `settings.general.title` is required when `mode` is `manual`.
 *
 * Without this the request goes out and comes back with the API's own wording,
 * naming a body path a node user has never seen: they filled in Settings →
 * Title. Catching it here keeps the message in the node's vocabulary and saves
 * a round trip that was always going to fail.
 *
 * The field cannot be marked `required` inside its collection (see
 * `titleField`), and no flag could see an expression that evaluates to an
 * empty string, so this is the check.
 */
export const requireTitleInManualMode: PreSendAction = async function (
	this: IExecuteSingleFunctions,
	requestOptions: IHttpRequestOptions,
): Promise<IHttpRequestOptions> {
	// Read as a choice, not as a string: `!== 'manual'` reads every unexpected
	// value as AI mode and skips the check entirely, and the value is sent to the
	// API as `mode` regardless.
	if (readChoice(this, 'mode', 'Mode', ['ai', 'manual'] as const, 'ai') !== 'manual') {
		return requestOptions;
	}

	const title = String(
		this.getNodeParameter('additionalFields.settings.general.title', '') ?? '',
	).trim();
	if (title.length > 0) return requestOptions;

	throw new NodeOperationError(this.getNode(), 'Title is missing', {
		message: 'A survey built in Manual mode needs a title',
		description:
			'Fill in Additional Fields → Settings → General → Title, or switch Mode to "AI" to have one generated.',
	});
};

/**
 * Copy a nested collection's fields into one section of the request body.
 *
 * The sections whose keys are a fixed list — `settings`, `welcome_page`,
 * `end_page` — used to be JSON fields, which asked the user to know both the
 * key names and their snake_case spelling. As collections they are click-together
 * instead, and this puts what was added back where the API expects it.
 *
 * A `preSend` rather than a dotted `send.property` on each field, for two
 * reasons. A dotted property materialises its section even when every field
 * inside resolves to nothing, and an empty `settings: {}` is a change that asks
 * for nothing — which the API refuses, naming a key the user never typed. And a
 * collection reports only the fields actually added, which is the distinction
 * the whole design rests on: a setting left out keeps its stored value, where
 * `false` turns it off.
 *
 * `keys` maps the n8n parameter name, the API key in camelCase as n8n's own
 * nodes name theirs, to the API key itself.
 *
 * `required` names keys the section cannot go without, filled with the given
 * value when the author did not add them. It exists for one case, and the case
 * is real: `welcome_page.enabled` and `end_page.enabled` are **not** optional
 * on `survey_create` — only the edit schema is `.partial()` — so a create that
 * sets nothing but a page title is refused with `end_page.enabled: expected
 * boolean, received undefined`. An n8n collection has no way to mark one of its
 * options required, which is how Make states the same rule, so the value is
 * supplied here instead. `true` is the only defensible fill: an author who
 * writes a welcome page on a new survey means it to be shown.
 */
export function setSectionIntoBody(
	path: string,
	section: string,
	keys: Record<string, string>,
	required: IDataObject = {},
): PreSendAction {
	return async function (
		this: IExecuteSingleFunctions,
		requestOptions: IHttpRequestOptions,
	): Promise<IHttpRequestOptions> {
		const collected = (this.getNodeParameter(path, {}) ?? {}) as IDataObject;

		const patch: IDataObject = {};
		for (const [parameter, apiKey] of Object.entries(keys)) {
			const value = collected[parameter];
			if (value === undefined) continue;
			// A string field the user added but left blank says nothing. Booleans
			// and arrays are kept exactly as given — `false` and `[]` are answers.
			if (typeof value === 'string' && value.trim().length === 0) continue;
			patch[apiKey] = typeof value === 'string' ? value.trim() : value;
		}

		if (Object.keys(patch).length === 0) return requestOptions;

		const body = (requestOptions.body as IDataObject) ?? {};
		requestOptions.body = {
			...body,
			[section]: { ...((body[section] as IDataObject) ?? {}), ...required, ...patch },
		};

		return requestOptions;
	};
}

/**
 * Put `appearance.branding.logo_url` on a `survey:create` body.
 *
 * Its own action rather than a shared one with `setLogoUrlIntoBody`: the two
 * read different parameters (`additionalFields.appearance.branding.logoUrl`
 * here, `updateFields.appearance.branding.logoUrl` there) and mean different things. On create
 * only a URL is meaningful, so there is no `null` escape — there is no stored
 * logo to remove from a survey that does not exist yet.
 */
export const setCreateLogoIntoBody: PreSendAction = async function (
	this: IExecuteSingleFunctions,
	requestOptions: IHttpRequestOptions,
): Promise<IHttpRequestOptions> {
	const raw = this.getNodeParameter('additionalFields.appearance.branding.logoUrl', '');
	const value = typeof raw === 'string' ? raw.trim() : '';
	if (value.length === 0) return requestOptions;

	const body = (requestOptions.body as IDataObject) ?? {};
	requestOptions.body = { ...body };
	assign(requestOptions.body as IDataObject, 'appearance.branding.logo_url', value);

	return requestOptions;
};

/**
 * Put `appearance.branding.logo_url` on the body, including the `null` that removes a logo.
 *
 * A `preSend` rather than a declarative body property because the API
 * distinguishes an absent key ("leave the logo alone") from an explicit `null`
 * ("remove it"), and a `type: 'string'` field cannot say both: an empty field
 * and a removal look alike to it. So the field is read here, and the body is
 * only touched when the author put something in it.
 *
 * The literal text `null`, or an expression returning `null`, is the removal.
 */
export const setLogoUrlIntoBody: PreSendAction = async function (
	this: IExecuteSingleFunctions,
	requestOptions: IHttpRequestOptions,
): Promise<IHttpRequestOptions> {
	const raw = this.getNodeParameter('updateFields.appearance.branding.logoUrl', '');
	const value = raw === null ? 'null' : typeof raw === 'string' ? raw.trim() : '';
	if (value.length === 0) return requestOptions;

	const body = (requestOptions.body as IDataObject) ?? {};
	requestOptions.body = { ...body };
	assign(requestOptions.body as IDataObject, 'appearance.branding.logo_url', value === 'null' ? null : value);

	return requestOptions;
};

/**
 * Refuse an empty identifier, or one that would split the path, before it is
 * interpolated into a URL: a folder or an invitation.
 *
 * The same two failures `requireSurveyId` guards against, for the IDs these
 * operations put in their path. An empty invitation ID would turn
 * `…/invites/{id}` into `…/invites/`, and a value carrying "/" would address a
 * different operation. Registered on the field, so it
 * runs exactly when the field is displayed.
 */
export function requireIdParameter(name: string, label: string): PreSendAction {
	return async function (
		this: IExecuteSingleFunctions,
		requestOptions: IHttpRequestOptions,
	): Promise<IHttpRequestOptions> {
		const raw = this.getNodeParameter(name, '') as unknown;
		const value = typeof raw === 'string' || typeof raw === 'number' ? String(raw).trim() : '';

		if (value.length === 0) {
			throw new NodeOperationError(this.getNode(), `${label} is missing`, {
				message: `Choose the ${label.toLowerCase()} this operation acts on`,
				description: `The "${label}" field is empty, or the expression on it resolved to nothing. Pick one from the list, or check the expression filling the field.`,
			});
		}
		if (value.includes('/') || /%2f/i.test(value)) {
			throw new NodeOperationError(this.getNode(), `${label} ID contains a path separator`, {
				message: `A ${label.toLowerCase()} ID is a single path segment`,
				description: `The "${label}" field resolved to a value containing "/" or "%2F", which the platform would read as extra path segments. Check the expression filling the field.`,
			});
		}
		return requestOptions;
	};
}
