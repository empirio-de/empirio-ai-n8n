import {
	NodeOperationError,
	type IDataObject,
	type IExecuteSingleFunctions,
	type IHttpRequestOptions,
	type INode,
	type INodeProperties,
	type PreSendAction,
} from 'n8n-workflow';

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

const BARE_DATE = /^\d{4}-\d{2}-\d{2}$/;
const ZONED_INSTANT = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2})(:\d{2}(?:\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/;
const LOCAL_INSTANT = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?$/;

/** The UTC offset of an IANA time zone at a moment, in minutes. */
function zoneOffsetMinutes(zone: string, utcMs: number): number {
	const parts = Object.fromEntries(
		new Intl.DateTimeFormat('en-US', {
			timeZone: zone,
			hourCycle: 'h23',
			year: 'numeric',
			month: 'numeric',
			day: 'numeric',
			hour: 'numeric',
			minute: 'numeric',
			second: 'numeric',
		})
			.formatToParts(new Date(utcMs))
			.filter((part) => part.type !== 'literal')
			.map((part) => [part.type, Number(part.value)]),
	);
	const wall = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second);
	return Math.round((wall - utcMs) / 60000);
}

/**
 * The offset, in minutes, under which a wall-clock time (given as if it were
 * UTC) is read in a time zone. Candidates are the offsets a day before, at and
 * a day after it; an offset fits when the moment it gives has that offset.
 *
 * A time in the hour a clock change repeats fits both: the larger offset is
 * its first occurrence, as Luxon reads it. A time in the hour a clock change
 * skips fits neither: the smaller offset, the one before a change forward,
 * moves it forward by the skipped time, east and west of UTC alike.
 */
function wallClockOffset(zone: string, wall: number): number {
	const day = 86_400_000;
	const candidates = [...new Set([wall - day, wall, wall + day].map((at) => zoneOffsetMinutes(zone, at)))];
	const fitting = candidates.filter((offset) => zoneOffsetMinutes(zone, wall - offset * 60000) === offset);
	return fitting.length > 0 ? Math.max(...fitting) : Math.min(...candidates);
}

/**
 * Read a `dateTime` parameter for an API field that takes a date and time with
 * an offset, or also a bare ISO 8601 date (`dates`).
 *
 * n8n's date picker stores a wall-clock time without an offset
 * (`YYYY-MM-DDTHH:mm:ss`); it is read in the workflow's time zone, as n8n shows
 * it, and sent with that zone's offset at that moment, summer time included
 * (see {@link wallClockOffset} for the hours a clock change skips or repeats).
 * Values with an offset, an expression's Date or Luxon DateTime and, where
 * `dates` allows them, bare dates pass as they are, except that missing
 * seconds are added, which some fields require. Empty is `undefined`; an
 * invalid Date or DateTime is refused rather than read as empty, which would
 * drop a bound.
 */
export function readInstant(
	context: ParameterContext & { getTimezone(): string },
	raw: unknown,
	displayName: string,
	{ dates = true }: { dates?: boolean } = {},
): string | undefined {
	const invalid = (description: string): never => {
		throw new NodeOperationError(context.getNode(), `${displayName} is an invalid date`, {
			message: `"${displayName}" is an invalid date and time`,
			description,
		});
	};
	let value = raw;
	if (value instanceof Date) {
		if (Number.isNaN(value.getTime())) invalid('The expression produced an invalid Date.');
		value = value.toISOString();
	} else if (typeof (value as { toISO?: unknown } | null)?.toISO === 'function') {
		const dateTime = value as { toISO(): unknown; invalidExplanation?: unknown };
		value = dateTime.toISO();
		if (typeof value !== 'string') {
			invalid(
				`The expression produced an invalid DateTime${typeof dateTime.invalidExplanation === 'string' ? `: ${dateTime.invalidExplanation}` : ''}.`,
			);
		}
	}
	if (value === undefined || value === null || (typeof value === 'string' && !value.trim()))
		return undefined;
	const text = typeof value === 'string' ? value.trim() : '';
	const zoned = ZONED_INSTANT.exec(text);
	if (zoned) return `${zoned[1]}${zoned[2] ?? ':00'}${zoned[3]}`;
	if (dates && BARE_DATE.test(text)) return text;
	const local = LOCAL_INSTANT.exec(text);
	if (!local) {
		throw new NodeOperationError(context.getNode(), `${displayName} is not a ${dates ? 'date' : 'date and time'}`, {
			message: `"${displayName}" has to be ${dates ? 'a date or ' : ''}a date and time, not ${describeValue(value)}`,
			description: `Pick it in the date picker, or give an ISO 8601 value such as ${dates ? '2026-12-01 or ' : ''}2026-12-01T09:00:00+01:00.`,
		});
	}
	const [year, month, day, hour, minute, second] = local.slice(1).map((part) => Number(part ?? 0));
	const minutes = wallClockOffset(context.getTimezone(), Date.UTC(year, month - 1, day, hour, minute, second));
	const pad = (n: number) => String(n).padStart(2, '0');
	const offset = `${minutes < 0 ? '-' : '+'}${pad(Math.floor(Math.abs(minutes) / 60))}:${pad(Math.abs(minutes) % 60)}`;
	return `${text}${local[6] === undefined ? ':00' : ''}${offset}`;
}

/**
 * Routing of a `dateTime` field to `property` on the query string or body.
 * `property` names the contract key; the preSend replaces the value n8n put
 * there with what {@link readInstant} reads, and removes it when empty.
 * `parameter` is the field's full path, `options.dateFrom` for a collection
 * option; `dates: false` refuses a bare date where the API needs a time.
 */
export function instantRouting(
	parameter: string,
	target: 'query' | 'body',
	property: string,
	displayName: string,
	{ dates = true }: { dates?: boolean } = {},
): NonNullable<INodeProperties['routing']> {
	const sendInstant: PreSendAction = async function (
		this: IExecuteSingleFunctions,
		request: IHttpRequestOptions,
	) {
		const value = readInstant(this, this.getNodeParameter(parameter, ''), displayName, { dates });
		const section = { ...(((target === 'query' ? request.qs : request.body) as IDataObject) ?? {}) };
		if (value === undefined) delete section[property];
		else section[property] = value;
		if (target === 'query') request.qs = section;
		else request.body = section;
		return request;
	};
	return { send: { type: target, property, preSend: [sendInstant] } };
}
