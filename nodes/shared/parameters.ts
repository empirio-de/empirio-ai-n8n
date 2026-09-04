import { NodeOperationError, type INode } from 'n8n-workflow';

/**
 * The part of an n8n execution context these readers need.
 *
 * Declared structurally rather than as a union of n8n's function interfaces so
 * one implementation covers all of them: the action node's preSends
 * (`IExecuteSingleFunctions`), its paginator (`IExecutePaginationFunctions`),
 * and the trigger node's webhook and lifecycle hooks (`IWebhookFunctions`,
 * `IHookFunctions`). They all carry these two members with these shapes.
 */
export interface ParameterContext {
	getNode(): INode;
	// eslint-disable-next-line @typescript-eslint/no-explicit-any
	getNodeParameter(parameterName: string, fallbackValue?: any, options?: unknown): unknown;
}

/**
 * Name a value the way an error message should, without ever printing the
 * value's own contents beyond a short quoted string.
 *
 * The point of these messages is that the author can tell *what arrived*, which
 * is the one thing a truthiness check throws away. `"{{ false }}"` and `false`
 * read identically once they have been coerced.
 *
 * Exported so the guards that cannot use {@link readChoice} or
 * {@link readToggle} — because they have their own vocabulary for the refusal —
 * still name the arriving value the same way. The two that used to roll their
 * own produced *"…has to be "Selected Rows" or "All Responses", not all"* for
 * `["all"]`, which contradicts itself since `all` *is* one of the two, and
 * *"not object"* for `null`.
 */
export function describeValue(value: unknown): string {
	if (typeof value === 'string') return `"${value.length > 60 ? `${value.slice(0, 60)}…` : value}"`;
	if (Array.isArray(value)) return 'a list';
	if (value === null) return 'null';
	if (typeof value === 'object') return 'an object';
	return String(value);
}

/**
 * Read a fixed-choice parameter, refusing any value the choice does not offer.
 *
 * Written for the same hazard as every other reader here: `getNodeParameter`
 * hands back whatever the parameter resolved to, and a cast — `as string`, `as
 * boolean` — asserts a type the value does not have to hold. A dropdown is only
 * a dropdown in the editor. A stored expression is evaluated like any other and
 * can produce a third value; a parameter carrying `noDataExpression` is handed
 * back **unevaluated**, so a stored `={{ 'raw' }}` arrives as the literal text
 * `{{ 'raw' }}`; and an AI tool call can push anything at all into a parameter
 * the model is allowed to fill in.
 *
 * Code downstream of such a read is written against the values the dropdown
 * offers. A value that is none of them answers to none of that code, so it is
 * refused here rather than being silently treated as whichever branch happens
 * to be last.
 */
export function readChoice<T extends string>(
	context: ParameterContext,
	parameterName: string,
	displayName: string,
	allowed: readonly T[],
	fallback: T,
): T {
	const raw = context.getNodeParameter(parameterName, fallback);
	if (typeof raw === 'string' && (allowed as readonly string[]).includes(raw)) return raw as T;

	throw new NodeOperationError(context.getNode(), `Unknown ${displayName}`, {
		message: `"${displayName}" has to be ${allowed.map((value) => `"${value}"`).join(' or ')}, not ${describeValue(raw)}`,
		description:
			'The field is a fixed choice, and the node acts on the values it offers — a value that is none of them is refused rather than falling through to whichever branch comes last. Pick the value in the dropdown instead of computing it.',
	});
}

/**
 * Read a boolean parameter, refusing anything that is not `true` or `false`.
 *
 * Truthiness is the specific mistake this exists to prevent. `if (!value)`
 * accepts every non-empty string as "on", so `"false"`, `"no"`, `"0"` and a
 * `noDataExpression` field's unevaluated `"{{ false }}"` all read as switched
 * on. On a toggle that guards a destructive request that is the whole guard,
 * gone.
 */
export function readToggle(
	context: ParameterContext,
	parameterName: string,
	displayName: string,
): boolean {
	const raw = context.getNodeParameter(parameterName, false);
	if (raw === true || raw === false) return raw;

	throw new NodeOperationError(context.getNode(), `Unknown ${displayName}`, {
		message: `"${displayName}" has to be switched on or off, not ${describeValue(raw)}`,
		description:
			'The field is a toggle, and the node reads it as one — anything that is neither `true` nor `false` is refused rather than being read for whether it merely looks set. Switch it in the node instead of computing it.',
	});
}
