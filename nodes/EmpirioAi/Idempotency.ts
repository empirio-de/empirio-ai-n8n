// The Idempotency-Key header every write sends: the key entered on the node, or one derived from
// the execution.
import { createHash, randomUUID } from 'node:crypto';
import {
	NodeOperationError,
	type IDataObject,
	type IExecuteSingleFunctions,
	type IHttpRequestOptions,
	type IWorkflowDataProxyData,
	type PreSendAction,
} from 'n8n-workflow';

import type { ParameterContext } from '../shared/parameters';
import { isLeftBlank } from './JsonBody';

/**
 * What the key needs from n8n: a preSend's `IExecuteSingleFunctions`, or one
 * item of the Invitation → Create custom operation (`InvitationCreate.ts`).
 */
export interface IdempotencyContext extends ParameterContext {
	getExecutionId(): string | undefined;
	getItemIndex(): number;
	getWorkflowDataProxy(itemIndex: number): IWorkflowDataProxyData;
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
function runsAsAiTool(context: IdempotencyContext): boolean {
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
function currentRunIndex(context: IdempotencyContext): number | null {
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
function nodeKeyPart(context: IdempotencyContext): string {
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
function invocationFingerprint(context: IdempotencyContext): string {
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
 *   that is destructive rather than merely duplicated: `row_number` is a rank that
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
function derivedIdempotencyKey(context: IdempotencyContext): string {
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
export function idempotencyKeyFor(context: IdempotencyContext): string {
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
