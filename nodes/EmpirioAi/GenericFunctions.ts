import { createHash, randomUUID } from 'node:crypto';
import {
	NodeOperationError,
	type IDataObject,
	type IExecuteSingleFunctions,
	type IHttpRequestOptions,
	type INodeExecutionData,
	type PostReceiveAction,
	type PreSendAction,
} from 'n8n-workflow';

import { describeValue, readChoice, readToggle } from '../shared/parameters';
import { REQUIRED_FIELDS_BY_TYPE } from '../shared/required-fields';
import {
	ALLOWED_FIELDS_BY_TYPE,
	IMAGE_OPTION_TYPES,
	QUESTION_TYPE_OPTIONS,
} from './QuestionBuilder';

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
function isLeftBlank(context: IExecuteSingleFunctions, parameterName: string): boolean {
	const stored = context.getNodeParameter(parameterName, '', { rawExpressions: true }) as unknown;

	return typeof stored === 'string' && !stored.startsWith('=') && stored.trim().length === 0;
}

/**
 * Namespace every generated `Idempotency-Key` carries.
 *
 * The keys are visible to the account that owns them — a conflict names the key
 * it conflicted with — so a key found there should say where it came from.
 */
const DERIVED_KEY_PREFIX = 'n8n';

/**
 * What n8n's expression layer substitutes for an execution ID a context does
 * not have — `PLACEHOLDER_EMPTY_EXECUTION_ID` in `n8n-core`.
 *
 * It is a *string*, and a non-empty one, so every emptiness test passes it: a
 * `length === 0` check, `?? ''`, `!executionId`. A key built on it would be
 * stable and identical for every write of every workflow on the host, forever
 * — the one failure worse than an unstable key, because the API would apply the
 * first write it ever saw and answer every later one from that record.
 *
 * The node reads `getExecutionId()`, which answers `undefined` rather than the
 * placeholder, so this is a backstop against a future n8n routing the
 * placeholder through the same accessor. It is named and refused rather than
 * left to a truthiness check to miss.
 */
const UNKNOWN_EXECUTION_ID = '__UNKNOWN__';

/**
 * Whether this run of the node is an AI tool call rather than a step in the
 * workflow's own execution.
 *
 * n8n compiles a `usableAsTool` node into a second, synthetic node type whose
 * name is the original plus `Tool`, and that is the type stored on the node and
 * handed back by `getNode()`. Both AI hosts — an **AI Agent** sub-node and an
 * **MCP Server Trigger** — run the node through that type, and both run it
 * through `makeHandleToolInvocation`, whose retry loop behaves differently from
 * the workflow's; see {@link derivedIdempotencyKey}.
 */
function runsAsAiTool(context: IExecuteSingleFunctions): boolean {
	const type = context.getNode()?.type;
	return typeof type === 'string' && type.endsWith('Tool');
}

/**
 * The run index of the node execution this preSend belongs to.
 *
 * A node runs once per pass over its input, and n8n starts the item index at 0
 * on every pass: a node inside a `Loop Over Items` writes item 0 again for each
 * batch. Execution + node + item therefore does not identify one write, and
 * without this the batches of one loop would all claim the same key and the
 * API would collapse them into a single change.
 *
 * `runIndex` is what separates the passes, and `WorkflowExecute` hands the
 * *same* one to every retry attempt of a pass — the `tryIndex` loop calls
 * `runNode(workflow, executionData, runExecutionData, runIndex, …)` with the
 * `runIndex` fixed outside it. That is exactly the distinction the key needs:
 * stable across attempts, different across passes.
 *
 * It is not on `IExecuteSingleFunctions` directly. The data proxy is built from
 * the same execution context and publishes it as `$runIndex`, which is the only
 * route to it from inside a preSend.
 */
function currentRunIndex(context: IExecuteSingleFunctions): number | null {
	const proxy = context.getWorkflowDataProxy(context.getItemIndex()) as {
		$runIndex?: unknown;
	};

	return typeof proxy?.$runIndex === 'number' ? proxy.$runIndex : null;
}

/**
 * The part of the key that names the node.
 *
 * `id` is what n8n assigns and keeps across renames, and it is a UUID, so it is
 * bounded and safe in a header. A workflow assembled by hand can still arrive
 * without one, and the name is then the only thing left — hashed, because a
 * node name is free text of any length and the API caps the key at 128
 * characters.
 */
function nodeKeyPart(context: IExecuteSingleFunctions): string {
	const node = context.getNode();
	if (typeof node?.id === 'string' && node.id.trim().length > 0) return node.id.trim();

	const name = typeof node?.name === 'string' ? node.name : '';
	return createHash('sha256').update(name).digest('hex').slice(0, 16);
}

/**
 * Serialise a value so that equal values always produce equal text.
 *
 * `JSON.stringify` alone does not: object keys come out in insertion order, and
 * a parameter object rebuilt per invocation has no guaranteed order. Keys are
 * sorted at every level, and anything JSON cannot carry is named by its type
 * rather than dropped — an omitted value would make two different parameter
 * sets hash the same.
 */
function canonicalJson(value: unknown, seen: Set<object> = new Set()): string {
	if (value === null) return 'null';
	if (typeof value === 'string') return JSON.stringify(value);
	if (typeof value === 'number' || typeof value === 'boolean') return String(value);
	if (typeof value !== 'object') return `<${typeof value}>`;

	if (seen.has(value)) return '<cycle>';
	seen.add(value);

	const text = Array.isArray(value)
		? `[${value.map((entry) => canonicalJson(entry, seen)).join(',')}]`
		: `{${Object.keys(value as Record<string, unknown>)
				.sort()
				.map(
					(key) =>
						`${JSON.stringify(key)}:${canonicalJson((value as Record<string, unknown>)[key], seen)}`,
				)
				.join(',')}}`;

	seen.delete(value);
	return text;
}

/**
 * A fingerprint of the write this run of the node is about to make, taken from
 * its own resolved parameters.
 *
 * Used only on the AI-tool path, where the parameters are the *only* thing that
 * differs between two calls: the model fills them in through `$fromAI`, and
 * `getNodeParameter` resolves them here to whatever it supplied for this call.
 * Everything positional — run index, item index — is the same for two calls and
 * *different* for two attempts of one call, which is the wrong way round.
 *
 * Read from the resolved parameters rather than from `requestOptions`, because
 * a preSend does not see the finished request: several parts of the body are
 * added by preSends that run after this one (the question list, the AI title),
 * so a hash taken here would miss exactly the fields a model varies.
 *
 * A parameter whose expression throws falls back to the stored template. Such a
 * run is going to fail anyway, and a fingerprint is not the place to raise it.
 */
function invocationFingerprint(context: IExecuteSingleFunctions): string {
	const stored = (context.getNode()?.parameters ?? {}) as IDataObject;
	const resolved: Record<string, unknown> = {};

	for (const name of Object.keys(stored).sort()) {
		// Never part of the fingerprint: this function only runs when the field
		// was left blank, and reading it back would be circular.
		if (name === 'idempotencyKey') continue;

		try {
			resolved[name] = context.getNodeParameter(name, null);
		} catch {
			resolved[name] = stored[name];
		}
	}

	return createHash('sha256').update(canonicalJson(resolved)).digest('hex').slice(0, 32);
}

/**
 * Build the key for a write the author did not name themselves.
 *
 * It has to hold two properties at once, and the obvious implementation —
 * `randomUUID()` — holds only the second:
 *
 * - **Stable across the attempts of one write.** n8n re-runs the whole node on
 *   `Retry On Fail`, preSends included, so a key minted inside a preSend is a
 *   *fresh key per attempt*, not per request. A retried write then reaches the
 *   API as an unrelated second write. For `response:delete` in `mode: "rows"`
 *   that is destructive rather than merely duplicated: `row_no` is a rank that
 *   re-ranks the moment the first attempt succeeds, so the retry deletes
 *   different rows.
 * - **Different across different writes.** Two items, two loop passes and two
 *   nodes are three separate intents and must not be deduplicated into one.
 *
 * What separates those two cases is not the same on every host the node runs
 * on, so the key is not derived the same way on all three.
 *
 * **The workflow's own execution.** Execution, node, pass and item. n8n fixes
 * the run index *outside* the retry loop here — `WorkflowExecute`'s `tryIndex`
 * loop calls `runNode(…, runIndex, …)` with the same `runIndex` every attempt —
 * so it is stable across attempts and different across passes, which is exactly
 * the distinction wanted. `n8n-<execution>-<node>-<run>-<item>`.
 *
 * **An AI tool call**, under an AI Agent. `makeHandleToolInvocation` takes
 * `const localRunIndex = runIndex++` *inside* its retry loop, so the run index
 * counts attempts here and cannot separate "attempt 2 of one call" from "call
 * 2". The item index is 0 for every call, and the input item belongs to the
 * *agent's* trigger, identical for every call it makes. The parameters are the
 * only thing left, and they are the right thing: the model fills them in per
 * call, and two attempts of one call resolve them identically.
 * `n8n-<execution>-<node>-t<fingerprint>`. The trade-off is stated where users
 * read it: two calls that ask for byte-identical writes inside one execution
 * are one write, which is what an idempotency key means and the safe direction
 * for the operation that motivates all of this.
 *
 * **An MCP Server Trigger.** The same tool path, but there is no execution to
 * name: `getExecutionId()` is `undefined`, and the expression layer answers
 * `$execution.id` with the literal `'__UNKNOWN__'`. Nothing distinguishes one
 * MCP session from the next, so a derived key would be the same for unrelated
 * writes days apart — the failure that is worse than no key at all. This host
 * gets a random key and the README says so, rather than a stable-looking one
 * that is not.
 *
 * Length: `n8n-` plus an execution ID, a 36-character node UUID and either two
 * small integers or a 32-character fingerprint stays inside the 128 characters
 * the API accepts.
 */
function derivedIdempotencyKey(context: IExecuteSingleFunctions): string {
	try {
		const executionId = String(context.getExecutionId() ?? '').trim();
		if (executionId.length === 0 || executionId === UNKNOWN_EXECUTION_ID) {
			return randomUUID();
		}

		const node = nodeKeyPart(context);

		if (runsAsAiTool(context)) {
			return `${DERIVED_KEY_PREFIX}-${executionId}-${node}-t${invocationFingerprint(context)}`;
		}

		const runIndex = currentRunIndex(context);
		const itemIndex = context.getItemIndex();

		if (runIndex === null || typeof itemIndex !== 'number') {
			return randomUUID();
		}

		return `${DERIVED_KEY_PREFIX}-${executionId}-${node}-${runIndex}-${itemIndex}`;
	} catch {
		return randomUUID();
	}
}

/** Resolve the `Idempotency-Key` this request should carry. */
function idempotencyKeyFor(context: IExecuteSingleFunctions): string {
	const raw = context.getNodeParameter('idempotencyKey', '') as unknown;

	// The field's whole purpose is that a retry lands on the same key, so a
	// value that vanished is the one thing it must not paper over. `''`, `null`
	// and `undefined` are indistinguishable in the resolved value, and the
	// fallback that used to sit here read all three as "left empty" — including
	// `={{ $json.orderId }}` against an item that no longer carries one, which
	// then went out under a fresh random key behind a green node.
	const blankOrRefuse = (): string => {
		if (isLeftBlank(context, 'idempotencyKey')) return derivedIdempotencyKey(context);

		throw new NodeOperationError(context.getNode(), 'Field resolved to nothing', {
			message: 'The "Idempotency Key" field is set, but produced no value',
			description:
				'It resolved to `null`, `undefined` or an empty string. An expression reading a key the incoming item no longer carries is the usual cause. Nothing is sent until it produces a key — clear the field again if you want the node to derive one from the execution instead.',
		});
	};

	if (raw === undefined || raw === null) return blankOrRefuse();

	if (typeof raw !== 'string' && typeof raw !== 'number') {
		throw new NodeOperationError(context.getNode(), 'Idempotency Key is not a key', {
			message: `The "Idempotency Key" field produced ${Array.isArray(raw) ? 'a list' : `a ${typeof raw}`}, not a key`,
			description:
				'The key travels in an HTTP header, so it has to be one line of text — an order ID, or an ID combined with the values being sent. Reduce the expression to a single value.',
		});
	}

	const provided = String(raw).trim();
	return provided.length > 0 ? provided : blankOrRefuse();
}

/**
 * Attach the `Idempotency-Key` header every write on the empirio REST API
 * requires.
 *
 * Uses the key entered in the node when there is one, so several executions can
 * be made to collapse into a single change, and otherwise derives one from the
 * execution itself — see {@link derivedIdempotencyKey} for why that is not a
 * random UUID.
 */
export const setIdempotencyKey: PreSendAction = async function (
	this: IExecuteSingleFunctions,
	requestOptions: IHttpRequestOptions,
): Promise<IHttpRequestOptions> {
	requestOptions.headers = {
		...requestOptions.headers,
		'Idempotency-Key': idempotencyKeyFor(this),
	};

	return requestOptions;
};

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

/**
 * Lift `data.aggregates` to the top of the item while keeping every sibling the
 * aggregates payload arrived with.
 *
 * `GET …/responses/aggregates` answers two keys, not one:
 *
 * ```json
 * { "aggregates": { "totalFiltered": 3, "questions": [] },
 *   "unresolved_question_ids": ["q_nope"] }
 * ```
 *
 * The operation used to declare `rootProperty: "data.aggregates"`, which
 * emitted `{"totalFiltered":3,"questions":[]}` and dropped the second key in
 * silence. That key is the only thing separating *"this question has no
 * answers"* from *"you asked for a question the published survey does not
 * have"* — a mistyped id, or one that exists solely in the working draft, lands
 * there rather than in the results — and the contract says so outright:
 * *"Check this before reading a missing question as 'no answers'."*
 * (`server/platform/_core/contracts/responses-output.ts`.)
 *
 * Flattening rather than emitting the envelope as-is keeps `totalFiltered` and
 * `questions` exactly where every shipped workflow already reads them, so the
 * field arrives as an addition instead of as a breaking change. The aggregate
 * keys are written last so that a future sibling sharing one of their names
 * cannot displace the value the item is named for.
 */
export const flattenAggregatesEnvelope: PostReceiveAction = async function (
	this: IExecuteSingleFunctions,
	items: INodeExecutionData[],
): Promise<INodeExecutionData[]> {
	return items.map((item) => {
		const json = item.json as IDataObject;
		const aggregates = json.aggregates;

		// An error shape, or a payload the API changed under us: pass it through
		// whole rather than reshaping something this does not recognise.
		if (typeof aggregates !== 'object' || aggregates === null || Array.isArray(aggregates)) {
			return item;
		}

		const siblings = { ...json };
		delete siblings.aggregates;

		return { ...item, json: { ...siblings, ...(aggregates as IDataObject) } };
	});
};

/** Upper bound the API enforces on one `mode: "rows"` delete request. */
const MAX_DELETE_ROW_NUMBERS = 1000;

/** Upper bound the API enforces on one `mode: "ids"` delete request. */
const MAX_DELETE_RESPONSE_IDS = 1000;

/**
 * Shape of the `response_id` every read surface hands out — the trigger item,
 * `Get Many` and the JSON export alike.
 *
 * A prefix plus 22 base64url characters. Mirrors
 * `PUBLIC_PARTICIPATION_ID_PATTERN` in
 * `server/platform/_core/contracts/responses.ts`, so a value the API would
 * refuse by naming a regular expression is refused here by naming the field and
 * the value instead.
 */
const RESPONSE_ID_PATTERN = /^(?:resp|part)_[A-Za-z0-9_-]{22}$/;

/** The three values `Delete Mode` may hold, as the API names them. */
type DeleteMode = 'ids' | 'rows' | 'all';

/**
 * Read `Delete Mode`, refusing anything that is not one of its three options.
 *
 * All three guards on `response:delete` are written as "this mode is not mine,
 * pass" — the confirmation only looks at `all`, the row parser only at `rows`,
 * the id parser only at `ids` — which is safe exactly as long as there is no
 * fourth value. An expression on the field produces one: `Delete Mode` is a
 * dropdown, but an expression is evaluated all the same, and one that resolved
 * to nothing put `{"mode": null}` on the wire past *both* guards that existed
 * then. The API refused that request, so nothing was destroyed; the point is
 * that no guard was consulted, and the next value that slips through may not be
 * one the API refuses.
 *
 * Reading the mode through here rather than adding a fourth preSend keeps the
 * guards independent of the order they run in: whichever is reached first
 * refuses the value, and none can be reached with a mode it does not
 * understand.
 */
function readDeleteMode(context: IExecuteSingleFunctions): DeleteMode {
	// The accessor fallback and the field definition share one default so the
	// editor and runtime cannot disagree about an omitted optional value.
	const raw = context.getNodeParameter('deleteMode', 'ids') as unknown;
	if (raw === 'ids' || raw === 'rows' || raw === 'all') return raw;

	throw new NodeOperationError(context.getNode(), 'Unknown delete mode', {
		// Through `describeValue`, like every other refusal in the package.
		// `String(raw)` rendered `["all"]` as the bare word `all`, which reads as a
		// contradiction — `all` *is* one of the values the same sentence lists —
		// and rendered an object as `[object Object]`.
		message: `"Delete Mode" has to be "Response IDs", "Selected Rows" or "All Responses", not ${describeValue(raw)}`,
		description:
			'The field is a fixed choice, and the node\u2019s safeguards are written against those three values: "All Responses" is refused without the "Confirm Delete All" toggle, "Selected Rows" needs a row list, and "Response IDs" needs a list of `resp_\u2026` / `part_\u2026` values. A value that is none of them answers to none of them, so it is refused here. Pick the mode in the dropdown instead of computing it.',
	});
}

/**
 * Turn the comma-separated `Response IDs` field into the string array
 * `DELETE /surveys/{survey_id}/responses` expects for `mode: "ids"`.
 *
 * This is the selector to prefer, and the reason is not style. A `row_no` is a
 * *rank*, resolved against the live response set at the moment of the call, so
 * a response arriving between the list and the delete shifts every rank by one
 * — two deletes both naming `row_numbers: [1]` were measured removing two
 * different participations inside a single execution. A `response_id` names one
 * participation for the whole of its life, which is also what makes the
 * operation safe to retry: an id whose participation is already gone comes back
 * under `already_deleted_response_ids` and answers `deleted_count: 0`, instead
 * of the delete moving on to somebody else\u2019s data.
 *
 * It matters more on this host than on any other: the trigger\u2019s own item hands
 * the author a `response_id`, so *trigger \u2192 decide \u2192 delete that response* is
 * the most obvious workflow in the package, and it could not be expressed at
 * all while `rows` was the only selector.
 *
 * The shape is checked locally for the same reason row numbers are: the API
 * refuses a malformed id by naming a regular expression, this refusal names the
 * value the author typed. A row number pasted into this field is the mistake
 * that having two selectors invites.
 */
export const setDeleteResponseIds: PreSendAction = async function (
	this: IExecuteSingleFunctions,
	requestOptions: IHttpRequestOptions,
): Promise<IHttpRequestOptions> {
	if (readDeleteMode(this) !== 'ids') {
		return requestOptions;
	}

	const raw = this.getNodeParameter('responseIds', '') as unknown;
	const values = Array.isArray(raw)
		? raw
		: String(raw ?? '')
				.split(',')
				.map((part) => part.trim())
				.filter((part) => part.length > 0);

	const responseIds = values.map((value) => {
		const id = typeof value === 'string' ? value.trim() : '';
		if (!RESPONSE_ID_PATTERN.test(id)) {
			throw new NodeOperationError(this.getNode(), 'Invalid response ID', {
				message: `${describeValue(value)} is not a response ID`,
				description:
					'A response ID is the `response_id` a read surface returned \u2014 the trigger item, Get Many, or a JSON export \u2014 and looks like `resp_wjTx0wZNwvjATA2vqQHpuA` or `part_jSh1yYC83FWbZ5by4cz4bg`. Separate several with commas. Row numbers belong in Delete Mode "Selected Rows" instead.',
			});
		}
		return id;
	});

	if (responseIds.length === 0) {
		throw new NodeOperationError(this.getNode(), 'No response IDs given', {
			message: 'Deleting by ID needs at least one response ID',
			description:
				'Enter the `response_id` values you want removed \u2014 the trigger item carries one, and so does every row of Get Many \u2014 or switch Delete Mode to "Selected Rows" or "All Responses". Nothing was deleted.',
		});
	}

	if (responseIds.length > MAX_DELETE_RESPONSE_IDS) {
		throw new NodeOperationError(this.getNode(), 'Too many response IDs', {
			message: `A single delete takes at most ${MAX_DELETE_RESPONSE_IDS} response IDs, got ${responseIds.length}`,
			description: 'Split the list across several executions.',
		});
	}

	requestOptions.body = {
		...((requestOptions.body as IDataObject) ?? {}),
		response_ids: responseIds,
	};

	return requestOptions;
};

/**
 * Turn the comma-separated `Row Numbers` field into the integer array
 * `DELETE /surveys/{survey_id}/responses` expects for `mode: "rows"`.
 *
 * A declarative `send` cannot do this: the API wants `[3, 7, 12]` and the field
 * yields `"3, 7, 12"`. Parsing here rather than asking the workflow author for
 * an expression keeps the common case typeable, and it lets a bad value fail
 * the item with a readable message instead of the API answering 400.
 */
export const setDeleteRowNumbers: PreSendAction = async function (
	this: IExecuteSingleFunctions,
	requestOptions: IHttpRequestOptions,
): Promise<IHttpRequestOptions> {
	if (readDeleteMode(this) !== 'rows') {
		return requestOptions;
	}

	const raw = this.getNodeParameter('rowNumbers', '') as unknown;
	const values = Array.isArray(raw)
		? raw
		: String(raw ?? '')
				.split(',')
				.map((part) => part.trim())
				.filter((part) => part.length > 0);

	const rowNumbers = values.map((value) => {
		const parsed = Number(value);
		if (!Number.isInteger(parsed) || parsed < 1) {
			throw new NodeOperationError(this.getNode(), 'Invalid row number', {
				message: `"${String(value)}" is not a row number`,
				description:
					'Row numbers are the whole numbers from the `row_no` field of Get Many, counted from 1. Separate several with commas.',
			});
		}
		return parsed;
	});

	if (rowNumbers.length === 0) {
		throw new NodeOperationError(this.getNode(), 'No row numbers given', {
			message: 'Deleting selected rows needs at least one row number',
			description:
				'Enter the `row_no` values you want removed, or switch Delete Mode to "All Responses".',
		});
	}

	if (rowNumbers.length > MAX_DELETE_ROW_NUMBERS) {
		throw new NodeOperationError(this.getNode(), 'Too many row numbers', {
			message: `A single delete takes at most ${MAX_DELETE_ROW_NUMBERS} row numbers, got ${rowNumbers.length}`,
			description: 'Split the list across several executions.',
		});
	}

	requestOptions.body = {
		...((requestOptions.body as IDataObject) ?? {}),
		row_numbers: rowNumbers,
	};

	return requestOptions;
};

/**
 * Refuse a `mode: "all"` delete unless the node explicitly confirms it.
 *
 * The API has no such gate — this one exists because the node is exposed to n8n
 * AI agents (`usableAsTool: true`), where "delete every response of this survey"
 * is otherwise one plausible-looking tool call away, with no undo.
 *
 * The confirmation is read through {@link readToggle} for the same reason
 * `Delete Mode` is read through {@link readDeleteMode}, and it is the harder
 * half of the pair. This guard used to be
 * `const confirmed = this.getNodeParameter('confirmDeleteAll', false) as boolean`
 * followed by `if (!confirmed)`, and the cast was an assertion, not a check:
 * every non-empty string is truthy, so `"false"`, `"no"` and `"0"` all read as
 * *confirmed*. `noDataExpression` on the field made it worse rather than
 * better — n8n hands a parameter that disallows expressions back
 * **unevaluated**, so a workflow storing `={{ false }}` arrived here as the
 * literal, truthy text `{{ false }}` and `DELETE …/responses {"mode":"all"}`
 * went out with the confirmation nominally off.
 *
 * So only a real `true` confirms; a real `false` is the ordinary refusal; and
 * anything else is refused separately, naming what arrived, because a value
 * that is not a toggle means the toggle is not what decided this.
 */
/**
 * The two exports offer different formats under one parameter name.
 *
 * `Export Responses` and `Export Charts` are separate operations, and both call
 * their format field `format` — the name the contract, the REST API, MCP and
 * Make all use. n8n stores parameters by name, so a workflow that picked `spss`
 * on Export Responses and then switched to Export Charts keeps `spss` and would
 * post it to the charts endpoint. Measured with `NodeHelpers.getNodeParameters`:
 * the value survives the switch.
 *
 * The API refuses it, but by then the run has failed with a message about a
 * field the author believes they set correctly. Catching it here names the
 * cause: the format belongs to the other operation.
 */
const EXPORT_FORMATS: Record<string, readonly string[]> = {
	exportResponses: ['csv', 'json', 'spss', 'xlsx'],
	exportCharts: ['chart_json', 'docx', 'pdf', 'pptx', 'pptx_images', 'zip_images'],
};

export const requireFormatOfThisExport: PreSendAction = async function (
	this: IExecuteSingleFunctions,
	requestOptions: IHttpRequestOptions,
): Promise<IHttpRequestOptions> {
	const operation = this.getNodeParameter('operation', '') as string;
	const allowed = EXPORT_FORMATS[operation];
	if (!allowed) return requestOptions;

	const format = this.getNodeParameter('format', '') as string;
	if (!format || allowed.includes(format)) return requestOptions;

	const other = Object.entries(EXPORT_FORMATS).find(
		([name, formats]) => name !== operation && formats.includes(format),
	);
	throw new NodeOperationError(this.getNode(), `Format "${format}" is not one this export offers`, {
		message: `"${format}" is not a format of ${operation === 'exportCharts' ? 'Export Charts' : 'Export Responses'}`,
		description: other
			? `It belongs to ${other[0] === 'exportCharts' ? 'Export Charts' : 'Export Responses'}. Both operations call the field Format, so the value stayed behind when the operation was switched — pick one of: ${allowed.join(', ')}.`
			: `Pick one of: ${allowed.join(', ')}.`,
	});
};

export const requireDeleteAllConfirmation: PreSendAction = async function (
	this: IExecuteSingleFunctions,
	requestOptions: IHttpRequestOptions,
): Promise<IHttpRequestOptions> {
	if (readDeleteMode(this) !== 'all') {
		return requestOptions;
	}

	if (!readToggle(this, 'confirmDeleteAll', 'Confirm Delete All')) {
		throw new NodeOperationError(this.getNode(), 'Delete All not confirmed', {
			message: 'Deleting all responses requires the "Confirm Delete All" toggle',
			description:
				'This removes every response of the survey and cannot be undone. Switch the toggle on in the node to allow it, or use Delete Mode "Selected Rows".',
		});
	}

	return requestOptions;
};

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
	const raw = this.getNodeParameter('surveyId', '') as unknown;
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
		throw new NodeOperationError(this.getNode(), 'Survey ID contains a path separator', {
			message: 'A survey ID is a single path segment',
			description:
				'The "Survey" field resolved to a value containing "/" or "%2F". The platform would read it as extra path segments and answer with a different operation than this node performs. Check the expression filling the field \u2014 a full URL belongs in the "By URL" mode, not the ID.',
		});
	}

	if (surveyId.length > 0) return requestOptions;

	throw new NodeOperationError(this.getNode(), 'Survey is missing', {
		message: 'This operation needs a survey to act on',
		description:
			'The "Survey" field is empty, or the expression on it resolved to nothing. An empty ID would leave the request on `/surveys/` \u2014 the collection \u2014 which answers "Method not allowed" for a write and the whole survey list for a read, so nothing is sent. Pick a survey, or check the expression filling the field.',
	});
};

/**
 * Refuse "Order: Ascending" together with "Include Incomplete Participations".
 *
 * The API answers 400 for the pair, and for a reason the node cannot work
 * around: an ascending page is a descending window mirrored against the total,
 * and the total counts only complete participations, so the mirrored window
 * would slide off the end and drop the oldest rows. Both options sit in the
 * same collection with nothing connecting them, which makes the combination
 * easy to assemble — so it is caught here, in the wording of the two fields the
 * author filled in, rather than by a round trip.
 */
export const rejectAscendingWithIncomplete: PreSendAction = async function (
	this: IExecuteSingleFunctions,
	requestOptions: IHttpRequestOptions,
): Promise<IHttpRequestOptions> {
	// Both read through the checking readers: the guard and the wire take their
	// value from the same parameter, so a value the guard does not recognise is
	// still sent. `={{ "true" }}` on the toggle used to walk straight past
	// `includeIncomplete !== true` and arrive at the API as `true`, which is
	// exactly the combination this refuses.
	const order = readChoice(this, 'options.order', 'Order', ['asc', 'desc'] as const, 'desc');
	const includeIncomplete = readToggle(
		this,
		'options.includeIncompleteParticipations',
		'Include Incomplete Participations',
	);

	if (order !== 'asc' || !includeIncomplete) return requestOptions;

	throw new NodeOperationError(this.getNode(), 'Incompatible options', {
		message: '"Order: Ascending" cannot be combined with "Include Incomplete Participations"',
		description:
			'Leave Order at "Descending", or drop "Include Incomplete Participations". Row numbers are the newest-first rank under either order, so a descending page addresses exactly the same responses.',
	});
};

/* ------------------------------------------------------------------------- */
/*                     Question builder → API question object                */
/* ------------------------------------------------------------------------- */

/** Pull the labels out of a sortable label list (`{ entry: [{ label }] }`). */
function labelsOf(value: unknown): string[] {
	const entries = (value as IDataObject | undefined)?.entry;
	if (!Array.isArray(entries)) return [];
	return entries
		.map((entry) => String((entry as IDataObject).label ?? '').trim())
		.filter((label) => label.length > 0);
}

/**
 * The same list, as objects, when the entries carry a picture.
 *
 * A bare string is the shape the API takes for an option that is only a label,
 * and `labelsOf` keeps producing it for the eighteen types that have no
 * pictures — sending `{label}` objects everywhere would be a gratuitous change
 * to every other question. An image option cannot use it: there is nowhere in a
 * string to put the image.
 */
function optionsWithImagesOf(value: unknown): Array<{ label: string; image_url?: string }> {
	const entries = (value as IDataObject | undefined)?.entry;
	if (!Array.isArray(entries)) return [];
	return entries
		.map((entry) => {
			const record = entry as IDataObject;
			const label = String(record.label ?? '').trim();
			const imageUrl = String(record.imageUrl ?? '').trim();
			return imageUrl.length > 0 ? { label, image_url: imageUrl } : { label };
		})
		.filter((option) => option.label.length > 0);
}

/**
 * Turn one builder entry into the question object the API expects.
 *
 * Filtering against `ALLOWED_FIELDS_BY_TYPE` is the substance here, not a
 * nicety: the API rejects a question carrying a field its type does not support
 * (`QUESTION_UNSUPPORTED_FIELDS`), and the form always renders *some* defaults —
 * a `max` of 5 exists on every entry whether or not the chosen type takes one.
 * Sending the form's raw values would fail for most types.
 */

/**
 * How each list field is checked. The two-option minimum is stricter than the
 * API, which only demands the key be present: a closed-choice question with one
 * option is a bug in the workflow, not a survey.
 */
const LIST_RULES: Record<string, { min: number; message: string; hint?: string }> = {
	options: {
		min: 2,
		message: 'needs at least two answer options',
		hint: 'Add them under "Answer Options", one entry per choice.',
	},
	matrix_rows: { min: 1, message: 'needs at least one row' },
	matrix_columns: { min: 1, message: 'needs at least one column' },
};

const TEXT_RATING_HINT = 'Text ratings use columns as their rating labels.';

function questionEntryToApi(
	this: IExecuteSingleFunctions,
	entry: IDataObject,
	index: number,
): IDataObject {
	const type = String(entry.type ?? '');
	const allowed = ALLOWED_FIELDS_BY_TYPE[type];
	if (allowed === undefined) {
		throw new NodeOperationError(this.getNode(), 'Unknown question type', {
			message: `Question ${index + 1} has the unknown type "${type}"`,
		});
	}

	const label = QUESTION_TYPE_OPTIONS.find((option) => option.value === type)?.name ?? type;
	const fail = (message: string, description?: string): never => {
		throw new NodeOperationError(this.getNode(), 'Incomplete question', {
			message: `Question ${index + 1} (${label}): ${message}`,
			description,
		});
	};

	const text = String(entry.question ?? '').trim();
	if (text.length === 0 && type !== 'content') {
		fail('needs question text');
	}

	// Everything the form could carry, keyed by the API's own field names. The
	// allowlist below decides what survives.
	// A subtitle without `showSubtitle` is stored but never rendered — the survey
	// templates gate the line on that flag — so the two always travel together.
	const subtitle = String(entry.subtitle ?? '').trim() || undefined;

	const candidate: IDataObject = {
		question: text,
		subtitle,
		show_subtitle: subtitle === undefined ? undefined : true,
		required: entry.required === true ? true : undefined,
		options: IMAGE_OPTION_TYPES.includes(String(entry.type) as (typeof IMAGE_OPTION_TYPES)[number])
			? optionsWithImagesOf(entry.answerOptions)
			: labelsOf(entry.answerOptions),
		matrix_rows: labelsOf(entry.matrixRows),
		matrix_columns: labelsOf(entry.matrixColumns),
		allow_other: entry.allowOther === true ? true : undefined,
		randomize_options: entry.randomizeOptions === true ? true : undefined,
		randomize_rows: entry.randomizeRows === true ? true : undefined,
		min_selections: Number(entry.minSelections) > 0 ? Number(entry.minSelections) : undefined,
		max_selections: Number(entry.maxSelections) > 0 ? Number(entry.maxSelections) : undefined,
		max: Number(entry.max) > 0 ? Number(entry.max) : undefined,
		// `min` is deliberately never sent. The API assigns the lower bound itself
		// and rejects the key outright ("min is assigned by the server and must
		// not be sent" — server/_shared/question-schema.ts), so passing the 1 it
		// would have used anyway is not harmless: it fails the whole create.
		content: String(entry.content ?? '').trim() || undefined,
		privacy_checkbox_label: String(entry.privacyCheckboxLabel ?? '').trim() || undefined,
	};

	const scaleMin = String(entry.scaleLabelMin ?? '').trim();
	const scaleMax = String(entry.scaleLabelMax ?? '').trim();
	if (scaleMin.length > 0 || scaleMax.length > 0) {
		candidate.scale_labels = {
			...(scaleMin.length > 0 ? { min: scaleMin } : {}),
			...(scaleMax.length > 0 ? { max: scaleMax } : {}),
		};
	}

	for (const field of REQUIRED_FIELDS_BY_TYPE[type] ?? []) {
		if (field === 'content') {
			if (candidate.content === undefined) {
				fail(
					'needs content text',
					type === 'privacy'
						? 'Put the consent text in "Content" — it is what the respondent agrees to.'
						: undefined,
				);
			}
			continue;
		}

		const rule = LIST_RULES[field];
		if (((candidate[field] as string[]) ?? []).length < rule.min) {
			fail(rule.message, type === 'text-rating' ? TEXT_RATING_HINT : rule.hint);
		}
	}

	// `Minimum Selections` and `Required` are two independent form controls whose
	// values are not independent at all. `survey-validation.ts` promotes a
	// checkbox with `minSelections >= 1` to required whenever it is visible \u2014 an
	// empty answer can never satisfy the minimum, so there is nothing else it
	// could mean \u2014 and a respondent who skips it is answered
	// `400 VALIDATION_REQUIRED`. A survey built with the minimum set and Required
	// off therefore ships a question nobody can skip while every surface that
	// reports `is_required` says they can.
	//
	// Refused rather than merely described, and it costs nothing to refuse:
	// `required: true` with a minimum and `required: false` with a minimum produce
	// the *identical* survey, because the validator promotes either one. No survey
	// becomes unreachable \u2014 the author simply has to say which of the two things
	// they meant. The builder is also the only surface in the package that sees
	// both values at once, and the one an AI agent fills in field by field, where
	// a description would go unread.
	//
	// The JSON question paths are deliberately not guarded the same way: a
	// `question_operations` patch may set `minSelections` on a question that is
	// already required, and the node cannot see the question it is patching.
	if (
		candidate.min_selections !== undefined &&
		candidate.required !== true &&
		(type === 'multiple-choice' || type === 'image-multiple-choice')
	) {
		fail(
			`"Minimum Selections" is ${String(candidate.min_selections)}, which makes the question mandatory, but "Required" is off`,
			'A respondent who skips a question with a minimum is refused with "please give a valid answer", so the two settings contradict each other. Switch "Required" on if the question is mandatory \u2014 the survey is then exactly the same one \u2014 or set "Minimum Selections" back to 0 if it is not.',
		);
	}

	const question: IDataObject = { type };
	for (const field of allowed) {
		const value = candidate[field];
		if (value === undefined) continue;
		if (Array.isArray(value) && value.length === 0) continue;
		question[field] = value;
	}

	return question;
}

/**
 * Read the `Questions (JSON)` field into the question array.
 *
 * Accepts both shapes the field can hold: the JSON text a person types, and the
 * array an expression such as `={{ $json.questions }}` hands over already
 * parsed. Everything that is neither — a blank field, an expression that
 * resolved to nothing, a scalar, an empty list — fails the item here rather
 * than creating a survey that has no questions in it.
 */
function questionsFromJson(this: IExecuteSingleFunctions): unknown {
	const raw = this.getNodeParameter('questions', '') as unknown;

	const noQuestions = (): NodeOperationError =>
		new NodeOperationError(this.getNode(), 'No questions', {
			message: 'A survey needs at least one question',
			description:
				'"Questions (JSON)" is empty, or its expression resolved to nothing — `null`, `undefined` or an empty list. Send a non-empty array of question objects, or switch Questions to "Builder" to fill the form instead.',
		});

	let parsed: unknown = raw;

	if (raw === undefined || raw === null) {
		throw noQuestions();
	}

	if (typeof raw === 'string') {
		const trimmed = raw.trim();
		if (trimmed.length === 0) {
			throw noQuestions();
		}

		try {
			parsed = JSON.parse(trimmed);
		} catch (error) {
			throw new NodeOperationError(this.getNode(), error as Error, {
				message: 'The "Questions" parameter must contain valid JSON',
				description: 'Switch Questions to "Builder" to fill the form instead.',
			});
		}
	}

	if (!Array.isArray(parsed)) {
		throw new NodeOperationError(this.getNode(), 'Questions is not a list', {
			message: 'The "Questions" parameter must be an array of question objects',
			description:
				'A single question still travels in a list, as `[{ "type": "text", "question": "…" }]`. Switch Questions to "Builder" to fill the form instead.',
		});
	}

	if (parsed.length === 0) {
		throw noQuestions();
	}

	return parsed;
}

/**
 * Put the `questions` array of `survey:create` on the body, from whichever
 * input the node is set to.
 *
 * Both branches live in one preSend rather than one per field, so the outcome
 * never depends on which of two hidden properties n8n happens to route.
 *
 * Neither input may end up sending nothing. `POST /surveys` accepts a create
 * without a `questions` key and answers 200, so a JSON field whose expression
 * resolved to `undefined` used to produce a real, empty survey behind a green
 * node — while the builder branch refused the same thing outright. Both
 * branches now hold the node's own position: a survey needs a question.
 */
/**
 * The parameter names one question form carries, as the Update builder's
 * Questions rows hand them over.
 *
 * Listed rather than derived from `questionEntryFields`, because those are UI
 * objects and two of them are called `max` — the star-rating one and the scale
 * one, split apart because their ceilings differ. A name read twice is
 * harmless; a name silently dropped is not.
 */
const QUESTION_ENTRY_PARAMETERS = [
	'type',
	'question',
	'required',
	'subtitle',
	'answerOptions',
	'matrixRows',
	'matrixColumns',
	'max',
	'scaleLabelMin',
	'scaleLabelMax',
	'content',
	'privacyCheckboxLabel',
	'allowOther',
	'randomizeOptions',
	'randomizeRows',
	'minSelections',
	'maxSelections',
] as const;

/**
 * Gather the question form when its fields are read as top-level parameters —
 * which is how `rowContext` in `UpdateBuilder.ts` presents one Update-builder
 * row. `survey:create`'s builder reads the same fields inside a
 * `fixedCollection` row instead. Both hand the result to `questionEntryToApi`,
 * so a question means the same thing either way and only one place has to
 * change when a type gains a field.
 *
 * Every read carries a fallback, and that is the whole subtlety of this
 * function. n8n does not hand a `preSend` the parameters as stored: `Workflow`'s
 * constructor rewrites them through `NodeHelpers.getNodeParameters` with
 * `returnNoneDisplayed: false`, which **deletes** every parameter the current
 * form does not display. A `single-choice` question therefore has no
 * `matrixRows` at all — not a `matrixRows` holding its default — and
 * `getNodeParameter` throws `Could not get parameter` for a name that is gone
 * unless something is passed. Without the fallback every run of this operation
 * failed, whatever the type.
 *
 * `null` rather than `undefined` because the two are not alike here: an
 * `undefined` fallback is indistinguishable from passing none. A key left off
 * the entry is what a builder row produces for a field its type does not show,
 * so absent stays absent, and `ALLOWED_FIELDS_BY_TYPE` inside
 * `questionEntryToApi` drops anything the type has no use for regardless.
 */
function questionEntryFromParameters(this: IExecuteSingleFunctions): IDataObject {
	const entry: IDataObject = {};
	for (const name of QUESTION_ENTRY_PARAMETERS) {
		const value = this.getNodeParameter(name, null);
		if (value !== null) entry[name] = value as IDataObject[string];
	}
	return entry;
}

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
	const field = String(this.getNodeParameter('optionField', 'options') ?? 'options');
	// Left off when it is the default, so the request says only what the author
	// chose — and a workflow saved before this field existed is unchanged.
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
 * Build one branching rule.
 *
 * Four of a rule's five fields are closed lists. Only the compared *value* is
 * open, and what it may hold depends on the watched question — an option id for
 * a choice question, `true`/`false` for a yes-no, a score for a rating.
 *
 * So the value branches on the **comparison** rather than on the question type,
 * and that is a parity decision rather than a convenience: the comparison is a
 * parameter of this operation, which `displayOptions` can branch on, where the
 * question's type is not — it lives inside the survey. Branching on the type
 * would have produced a form that works in Zapier and nowhere else.
 */
export const buildLogicRuleAddIntoBody: PreSendAction = async function (
	this: IExecuteSingleFunctions,
	requestOptions: IHttpRequestOptions,
): Promise<IHttpRequestOptions> {
	const questionId = requireId.call(this, 'questionId', 'a question to watch');
	const condition = String(this.getNodeParameter('condition', 'equals') ?? 'equals');
	// `ruleAction`, not `action`: n8n's linter reads a parameter named `action`
	// as an operation list and demands an `action:` label on every entry of it.
	// The request key stays `action`; only the parameter is renamed.
	const action = String(this.getNodeParameter('ruleAction', 'show-question') ?? 'show-question');

	const values = EQUALITY_CONDITIONS.has(condition)
		? [
				...asStringList(this.getNodeParameter('optionValues', [])),
				...asStringList(this.getNodeParameter('value', '')),
			]
		: asStringList(this.getNodeParameter('value', ''));

	if (values.length === 0) {
		throw new NodeOperationError(this.getNode(), 'No value to compare against', {
			message: EQUALITY_CONDITIONS.has(condition)
				? 'Choose at least one answer, or type one in Other Value'
				: 'Fill in the value to compare against',
			description: EQUALITY_CONDITIONS.has(condition)
				? 'A yes-no question compares against true or false, and a rating or scale against the number itself — those have no answer list to choose from.'
				: undefined,
		});
	}

	const rule: IDataObject = { question_id: questionId, condition, values, action };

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
function translationText(
	this: IExecuteSingleFunctions,
	collection: string,
	fields: Array<[string, string]>,
): IDataObject {
	const collected = (this.getNodeParameter(collection, {}) ?? {}) as IDataObject;
	const patch: IDataObject = {};

	for (const [name, apiKey] of fields) {
		const value = collected[name];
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

	const patch = translationText.call(this, 'text', [
		['title', 'title'],
		['description', 'description'],
	]);

	const welcomePage = translationText.call(this, 'text', [
		['welcomeTitle', 'title'],
		['welcomeDescription', 'description'],
	]);
	if (Object.keys(welcomePage).length > 0) patch.welcomePage = welcomePage;

	const endPage = translationText.call(this, 'text', [
		['endTitle', 'title'],
		['endDescription', 'description'],
		['endButtonText', 'buttonText'],
	]);
	if (Object.keys(endPage).length > 0) patch.endPage = endPage;

	if (Object.keys(patch).length === 0) {
		throw new NodeOperationError(this.getNode(), 'Nothing to translate', {
			message: 'Add at least one piece of text to translate',
		});
	}

	patch.status = String(this.getNodeParameter('status', 'ai_generated') ?? 'ai_generated');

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

	const patch = translationText.call(this, 'text', [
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

export const buildQuestionsIntoBody: PreSendAction = async function (
	this: IExecuteSingleFunctions,
	requestOptions: IHttpRequestOptions,
): Promise<IHttpRequestOptions> {
	const withQuestions = (questions: unknown): IHttpRequestOptions => {
		requestOptions.body = {
			...((requestOptions.body as IDataObject) ?? {}),
			questions,
		};
		return requestOptions;
	};

	if (
		readChoice(this, 'questionInput', 'Questions', ['builder', 'json'] as const, 'builder') ===
		'json'
	) {
		return withQuestions(questionsFromJson.call(this));
	}

	const raw = this.getNodeParameter('questionsBuilder', {}) as IDataObject;
	const entries = Array.isArray(raw.question) ? (raw.question as IDataObject[]) : [];

	if (entries.length === 0) {
		throw new NodeOperationError(this.getNode(), 'No questions', {
			message: 'A survey needs at least one question',
			description: 'Add one with the "Add Question" button, or switch Questions to JSON.',
		});
	}

	return withQuestions(entries.map((entry, index) => questionEntryToApi.call(this, entry, index)));
};

/**
 * `metadata.title` is required when `mode` is `manual`.
 *
 * Without this the request goes out and comes back with the API's own wording —
 * "metadata.title is required in manual mode." A node user has never seen that
 * path: they filled in a field labelled "Title" and have no reason to know a
 * REST API sits behind it. Catching it here keeps the message in the node's
 * vocabulary and saves a round trip that was always going to fail.
 *
 * The parameter's own `required: true` already blocks the empty-field case
 * before the run. It cannot see an expression that evaluates to an empty
 * string, which is why this stays as the backstop.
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

	const title = String(this.getNodeParameter('title', '') ?? '').trim();
	if (title.length > 0) return requestOptions;

	throw new NodeOperationError(this.getNode(), 'Title is missing', {
		message: 'A survey built in Manual mode needs a title',
		description: 'Fill in the "Title" field, or switch Mode to "AI" to have one generated.',
	});
};

/**
 * Put the survey's run window on the body as `schedule`.
 *
 * Both instants are read by one action, and it writes the section once — n8n
 * runs the `preSend` of every field the author filled in, so two independent
 * actions would each build their own `schedule` and the second would replace
 * the first. Reading both here also lets the section be omitted entirely when
 * neither field was touched, which is what leaves an existing window alone.
 *
 * The literal text `null` removes an instant, the same escape `Logo Path` uses:
 * an empty `dateTime` control means "not touching this", and the API needs the
 * two told apart. Anything else is passed through as the author gave it — n8n
 * produces an ISO string with an offset, which is the shape the API takes, and
 * a value that is not one is refused there by name rather than guessed at here.
 */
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
 * `keys` maps the n8n parameter name to the API's, so the node can keep
 * camelCase (its linter requires it) while the request stays snake_case.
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

export function setScheduleIntoBody(collection: string): PreSendAction {
	return async function (
		this: IExecuteSingleFunctions,
		requestOptions: IHttpRequestOptions,
	): Promise<IHttpRequestOptions> {
		const read = (field: string): string | null | undefined => {
			const raw = this.getNodeParameter(`${collection}.${field}`, '');
			if (typeof raw !== 'string') return undefined;
			const value = raw.trim();
			if (value.length === 0) return undefined;
			return value === 'null' ? null : value;
		};

		const start = read('scheduleStart');
		const end = read('scheduleEnd');
		if (start === undefined && end === undefined) return requestOptions;

		const body = (requestOptions.body as IDataObject) ?? {};
		requestOptions.body = {
			...body,
			schedule: {
				...((body.schedule as IDataObject) ?? {}),
				...(start === undefined ? {} : { start_at: start }),
				...(end === undefined ? {} : { end_at: end }),
			},
		};

		return requestOptions;
	};
}

/**
 * Put `design.logo_url` on a `survey:create` body.
 *
 * Its own action rather than a shared one with `setLogoUrlIntoBody`: the two
 * read different parameters (`additionalFields.logoUrl` here,
 * `updateFields.logoUrl` there) and mean different things. On create only a URL
 * is meaningful, so there is no `null` escape — there is no stored logo to
 * remove from a survey that does not exist yet.
 */
export const setCreateLogoIntoBody: PreSendAction = async function (
	this: IExecuteSingleFunctions,
	requestOptions: IHttpRequestOptions,
): Promise<IHttpRequestOptions> {
	const raw = this.getNodeParameter('additionalFields.logoUrl', '');
	const value = typeof raw === 'string' ? raw.trim() : '';
	if (value.length === 0) return requestOptions;

	const body = (requestOptions.body as IDataObject) ?? {};
	requestOptions.body = {
		...body,
		design: { ...((body.design as IDataObject) ?? {}), logo_url: value },
	};

	return requestOptions;
};

/**
 * Put `design.logo_url` on the body, including the `null` that removes a logo.
 *
 * A `preSend` rather than `send: { type: 'body', property: 'design.logo_url' }`
 * for the same reason `setAiTitleIntoBody` is one, plus a second: the API
 * distinguishes an absent key ("leave the logo alone") from an explicit `null`
 * ("remove it"), and a declarative `value` expression cannot express both from
 * a `type: 'string'` field — an empty field and a removal look alike to it, and
 * a dotted body property materialises `design: {}` even when it resolves to
 * nothing, which turns "no design change" into a section the API then finds
 * empty. So the field is read here, and the body is only touched when the
 * author put something in it.
 *
 * The literal text `null` is the removal, because a string field has no other
 * way to say it.
 */
export const setLogoUrlIntoBody: PreSendAction = async function (
	this: IExecuteSingleFunctions,
	requestOptions: IHttpRequestOptions,
): Promise<IHttpRequestOptions> {
	const raw = this.getNodeParameter('updateFields.logoUrl', '');
	const value = typeof raw === 'string' ? raw.trim() : '';
	if (value.length === 0) return requestOptions;

	const body = (requestOptions.body as IDataObject) ?? {};
	requestOptions.body = {
		...body,
		design: {
			...((body.design as IDataObject) ?? {}),
			logo_url: value === 'null' ? null : value,
		},
	};

	return requestOptions;
};

/**
 * Put the AI-mode survey title on `metadata.title`, and leave `metadata` out
 * of the request entirely when there is no title to put there.
 *
 * The declarative form this replaces —
 * `send: { property: 'metadata.title', value: '={{$value || undefined}}' }` —
 * cannot express "omit". n8n assembles the body with lodash `set`, which
 * materialises the parent before it assigns, so an undefined title still left
 * `metadata: {}` on the wire. That is a claim the node does not mean to make:
 * `POST /surveys` reads a missing `metadata` as "let the model name the
 * survey" (`surveyCreateMetadataSchema`) and a present one as a metadata patch,
 * which an empty object then fails to satisfy.
 *
 * Only AI mode needs this. In manual mode a title is mandatory, and
 * `requireTitleInManualMode` refuses the item before an empty one could reach
 * the wire.
 */
export const setAiTitleIntoBody: PreSendAction = async function (
	this: IExecuteSingleFunctions,
	requestOptions: IHttpRequestOptions,
): Promise<IHttpRequestOptions> {
	const title = String(this.getNodeParameter('title', '') ?? '').trim();
	if (title.length === 0) return requestOptions;

	const body = (requestOptions.body as IDataObject) ?? {};

	requestOptions.body = {
		...body,
		metadata: { ...((body.metadata as IDataObject) ?? {}), title },
	};

	return requestOptions;
};
