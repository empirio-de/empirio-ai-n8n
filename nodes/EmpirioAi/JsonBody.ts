// JSON fields on the request body: a JSON parameter parsed into its body property, and a field left
// blank told apart from an expression that resolved to nothing.
import {
	NodeOperationError,
	type IDataObject,
	type IExecuteSingleFunctions,
	type IHttpRequestOptions,
	type PreSendAction,
} from 'n8n-workflow';

import { describeValue, type ParameterContext } from '../shared/parameters';

/**
 * Whether a field is blank because the author left it blank, rather than
 * because an expression on it produced nothing.
 *
 * `getNodeParameter` hands back the *resolved* value, and there `''`, `null`
 * and `undefined` are indistinguishable — which is what let a null-resolving
 * expression pass for an untouched field. `rawExpressions` hands back what is
 * stored on the node instead: an `=`-prefixed template when the author wrote an
 * expression, the literal text otherwise. Only the literal case is a field that
 * was genuinely left empty.
 *
 * A value stored as anything but a string (an object pushed in by an AI tool
 * call, say) is treated as set, because there is no empty form control behind
 * it.
 */
export function isLeftBlank(context: ParameterContext, parameterName: string): boolean {
	const stored = context.getNodeParameter(parameterName, '', { rawExpressions: true }) as unknown;

	return typeof stored === 'string' && !stored.startsWith('=') && stored.trim().length === 0;
}

/**
 * Parse a JSON node parameter and place it on the request body.
 *
 * Used for the structural sections of `POST /surveys` and
 * `PATCH /surveys/{survey_id}` (questions, question operations, logic rules,
 * …), which are too deeply structured for individual UI fields.
 *
 * The obvious alternative — `send: { value: '={{ JSON.parse($value) }}' }` —
 * is exactly what this exists to replace. An expression that throws makes n8n
 * drop the property and send the request anyway, so a survey update carrying
 * malformed settings applied the title, discarded the settings and still
 * reported success. A preSend can fail the item instead, naming the field the
 * author sees.
 *
 * The same reasoning covers an expression that *resolves* to nothing.
 * `={{ $json.settings }}` against an item that no longer carries `settings`
 * yields `undefined`, and n8n never registers this preSend for a field the
 * author did not add — `RoutingNode` walks a collection's options only for the
 * keys present in its value (`n8n-core`, `getRequestOptionsFromParameters`,
 * `Object.keys(value).includes(propertyOption.name)`). So "nothing to send"
 * here always means an author who asked for something and got nothing, and it
 * fails the item rather than quietly dropping the field.
 *
 * A JSON *scalar* is refused rather than forwarded. `42` parses, and used to
 * travel as `{"settings": 42}` on all seven structured fields; the API refuses
 * it, so the only cost was a round trip — but every one of these fields takes
 * either an object or an array, the field itself knows which, and saying so is
 * strictly better than sending a value that cannot mean anything. The shape is
 * declared per call site rather than inferred, so the message can name the
 * container the API actually wants.
 *
 * An *empty* container is refused for the same reason one step further on. `[]`
 * and `{}` are the right shape and still ask for nothing, and the API refuses an
 * update that requests nothing. See the guard below for why it is refused rather
 * than dropped, and for the line it draws between an empty form control and an
 * expression that produced no entries.
 *
 * @param parameterName Path of the node parameter, including the collection it
 *                      sits in (`updateFields.settings`) — that is what
 *                      `getNodeParameter` addresses.
 * @param bodyProperty  Key the parsed value takes on the request body.
 * @param displayName   Label the node shows for the field, used in the error.
 * @param expected      Container the API takes here: a JSON object of keys, or
 *                      an array of entries.
 */
export function parseJsonIntoBody(
	parameterName: string,
	bodyProperty: string,
	displayName: string,
	// Required, with no default: every one of these fields takes one container or
	// the other, and a new field added without saying which is a decision that
	// should not be made by whichever default happened to be written here.
	expected: 'object' | 'array',
): PreSendAction & { bodyProperty: string } {
	const action = async function (
		this: IExecuteSingleFunctions,
		requestOptions: IHttpRequestOptions,
	): Promise<IHttpRequestOptions> {
		if (
			parameterName.startsWith('updateFields.') &&
			this.getNodeParameter('editInput', 'json') === 'builder'
		)
			return requestOptions;
		const raw = this.getNodeParameter(parameterName, '') as unknown;

		const resolvedToNothing = (): NodeOperationError =>
			new NodeOperationError(this.getNode(), 'Field resolved to nothing', {
				message: `The "${displayName}" field is set, but produced no value`,
				description:
					'It resolved to `null`, `undefined` or an empty result. An expression reading a key the incoming item no longer carries is the usual cause. Nothing is sent until it produces JSON — remove the field again if you did not mean to send it.',
			});

		if (raw === undefined || raw === null) {
			if (isLeftBlank(this, parameterName)) {
				return requestOptions;
			}

			throw resolvedToNothing();
		}

		let parsed: unknown = raw;

		if (typeof raw === 'string') {
			const trimmed = raw.trim();
			if (trimmed.length === 0) {
				if (isLeftBlank(this, parameterName)) {
					return requestOptions;
				}

				throw resolvedToNothing();
			}

			try {
				parsed = JSON.parse(trimmed);
			} catch (error) {
				throw new NodeOperationError(this.getNode(), error as Error, {
					message: `The "${displayName}" field must contain valid JSON`,
					description:
						'Check the value for a stray comma, a missing quote or a truncated expression result. Nothing is sent until it parses.',
				});
			}
		}

		const isArray = Array.isArray(parsed);
		const isObject = typeof parsed === 'object' && parsed !== null && !isArray;

		if (expected === 'array' ? !isArray : !isObject) {
			throw new NodeOperationError(this.getNode(), 'Wrong JSON shape', {
				message:
					expected === 'array'
						? `The "${displayName}" field must contain a JSON array, not ${describeValue(parsed)}`
						: `The "${displayName}" field must contain a JSON object, not ${describeValue(parsed)}`,
				description:
					expected === 'array'
						? 'This field takes a list of entries, as `[{ \u2026 }]`. A single entry still travels in a list. Nothing is sent until it does.'
						: 'This field takes an object of keys, as `{ "\u2026": \u2026 }`. Nothing is sent until it does.',
			});
		}

		// An empty container asks for nothing, and asking for nothing is not a
		// request this API takes: `PATCH /surveys/{survey_id}` answers
		// `400 No change was requested: <section> carried no fields` — measured
		// for all seven sections — because a delta whose sections are all empty
		// converges on the stored draft and would otherwise come back as *"the
		// draft already matched the requested state"*, which asserts agreement
		// about a state the caller never named (`use-cases/surveys.ts`,
		// `sectionRequestsSomething`).
		//
		// Refused here rather than dropped, for two reasons. Dropping it silently
		// is the one thing this whole function exists to prevent: a field the
		// author filled in has to either travel or fail, never vanish. And
		// dropping the *only* section leaves `{"mode":"manual"}` on the wire,
		// which the API answers with the vaguer *"At least one section field … is
		// required in manual mode"* — a worse message than the one it replaces,
		// and one that no longer names the field the author typed into.
		//
		// Deliberately stricter than the API, which refuses only when *every*
		// section is empty: `logic_rule_operations: []` beside a real
		// `question_operations` is accepted there and quietly does nothing.
		//
		// Stricter still for `answer_filters`, the one read filter routed through
		// here: `POST …/responses/export/responses` with `answer_filters: []`
		// answers `200` and exports all 54 rows — measured — because an empty
		// filter list is a valid request for no filtering. Refusing is kept all
		// the same, and it is the safer of the two: an expression that produced
		// no filters means the author's selection came up empty, and handing them
		// the *whole* export in that case is the quiet wrong answer this function
		// exists to prevent. The sentence above about `PATCH` is about the write
		// sections only.
		//
		// A field the author never filled in never reaches here — `isLeftBlank`
		// returned above. That is the distinction being kept: an empty form
		// control means "I am not touching this section", while an expression that
		// produced `[]` means "I asked for entries and there were none".
		const isEmptyContainer = Array.isArray(parsed)
			? parsed.length === 0
			: Object.keys(parsed as IDataObject).length === 0;

		if (isEmptyContainer) {
			throw new NodeOperationError(this.getNode(), 'Field requests nothing', {
				message: `The "${displayName}" field is an empty ${
					expected === 'array' ? 'list' : 'object'
				}, which asks for no change`,
				description:
					'A section has to carry something \u2014 the API refuses an update that requests nothing. Remove the field again to mean \u201cdo not touch this section\u201d. An expression that produced no entries is the usual way to arrive here, so gate the update on an If node when there may be nothing to send.',
			});
		}

		requestOptions.body = {
			...((requestOptions.body as IDataObject) ?? {}),
			[bodyProperty]: parsed,
		};

		return requestOptions;
	} as PreSendAction;

	// The key this action writes onto the body, exposed so a test can ask the
	// node what it sends without re-deriving it from the source. The n8n
	// runtime ignores extra properties on a preSend action.
	return Object.assign(action, { bodyProperty });
}
