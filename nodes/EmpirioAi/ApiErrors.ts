import {
	NodeApiError,
	type IDataObject,
	type IExecuteSingleFunctions,
	type IN8nHttpFullResponse,
	type INode,
	type INodeExecutionData,
	type INodeProperties,
	type JsonObject,
	type PostReceiveAction,
} from 'n8n-workflow';

/**
 * How a refused request reads in n8n.
 *
 * n8n raises an HTTP failure of a declarative operation with a headline chosen
 * by status code ("Forbidden - perhaps check your credentials?") and the API's
 * own sentence tucked into the description. For most refusals that headline is
 * wrong: a survey owner whose plan excludes session comparison gets a
 * 403 that has nothing to do with credentials. So every operation requests with
 * `ignoreHttpStatusErrors: { ignore: true, except: [401] }` and runs `presentApiError` first: it raises the same
 * `NodeApiError` with the same HTTP code — Retry On Fail, Continue On Fail and
 * the error output behave exactly as before — but with the API's message as the
 * headline and its error code in the description.
 *
 * HTTP 401 remains an exception so OAuth can refresh and retry, including on later pages.
 * Two cases keep n8n's own wording, because it is the useful one there: a 403
 * without a plan code (`forbidden`, `insufficient_scope`) is about the
 * credential or the account's access, and a response without a readable
 * message (a gateway page, an empty body) has nothing better to show.
 */

/** Codes whose 403 is about the credential or access rights, not the plan. */
const CREDENTIAL_CODES = new Set(['forbidden', 'insufficient_scope']);

/** A next step for codes whose API sentence alone does not say what to do in n8n. */
const CODE_HINTS: Record<string, string> = {
	plan_feature_required:
		"The survey owner's plan does not include this feature. Ask the owner to upgrade, or skip this operation. Upgrading the connected account does not unlock someone else's survey.",
	plan_features_exceeded:
		"The survey uses features the owner's plan does not include. Remove them with Survey → Update, or ask the owner to upgrade.",
	idempotency_key_conflict:
		'The request key was already used with different data. Run the workflow again to send a new request.',
	rate_limited:
		'The API rate limit was reached. Wait for the time in the Retry-After header before running again.',
};

interface ApiErrorBody {
	code?: string;
	message?: string;
}

function errorOf(body: unknown): ApiErrorBody {
	if (!body || typeof body !== 'object') return {};
	const error = (body as IDataObject).error;
	if (!error || typeof error !== 'object') return {};
	const { code, message } = error as IDataObject;
	return {
		code: typeof code === 'string' ? code : undefined,
		message: typeof message === 'string' && message.trim() ? message.trim() : undefined,
	};
}

/** The headline and description for one refusal, or undefined to keep n8n's own. */
function presentation(
	status: number,
	error: ApiErrorBody,
): { message: string; description: string } | undefined {
	if (!error.message) return undefined;
	if (status === 403 && (!error.code || CREDENTIAL_CODES.has(error.code))) return undefined;
	const hint = error.code ? CODE_HINTS[error.code] : undefined;
	const code = error.code ? `Error code: ${error.code}.` : `HTTP ${status}.`;
	return { message: error.message, description: hint ? `${hint} ${code}` : code };
}

/** The `NodeApiError` for one refused response, with the API's sentence as its headline. */
export function apiRefusal(node: INode, status: number, responseBody: unknown): NodeApiError {
	const body =
		responseBody && typeof responseBody === 'object'
			? (responseBody as JsonObject)
			: ({ message: String(responseBody ?? '') } as JsonObject);
	const error = errorOf(body);
	const shown = presentation(status, error);

	return new NodeApiError(node, body, {
		httpCode: String(status),
		...(shown ?? { description: error.message }),
	});
}

/**
 * Raise a refused response as a `NodeApiError`, or pass a successful one on.
 *
 * Runs as the first output action of every operation, which requests with
 * `ignoreHttpStatusErrors` (see `withApiErrorPresentation`). A paginated
 * operation runs it for every page, so a refused page stops the walk.
 */
export const presentApiError: PostReceiveAction = async function (
	this: IExecuteSingleFunctions,
	items: INodeExecutionData[],
	response: IN8nHttpFullResponse,
): Promise<INodeExecutionData[]> {
	const status = Number(response?.statusCode ?? 200);
	if (status < 400) return items;
	throw apiRefusal(this.getNode(), status, response.body);
};

type Routing = NonNullable<INodeProperties['routing']>;

/** Add the error presentation to one operation's routing, once. */
function withPresentation(routing: Routing): Routing {
	const actions = routing.output?.postReceive ?? [];
	if (actions.includes(presentApiError)) return routing;
	return {
		...routing,
		request: { ...routing.request, ignoreHttpStatusErrors: { ignore: true, except: [401] } },
		output: { ...routing.output, postReceive: [presentApiError, ...actions] },
	};
}

/**
 * Give every operation of the node the error presentation above.
 *
 * Applied to the node's properties as a whole rather than written into each
 * operation, so an operation added later cannot forget it — an operation that
 * requested with `ignoreHttpStatusErrors` and no error action would report a
 * refusal as a successful item. Only `options` entries that carry a request are
 * touched. Their routing is copied, never mutated, so the description modules
 * stay as their own tests read them.
 */
export function withApiErrorPresentation(properties: INodeProperties[]): INodeProperties[] {
	return properties.map((property) => {
		if (property.name !== 'operation' || !Array.isArray(property.options)) return property;
		return {
			...property,
			options: property.options.map((option) => {
				const routing = (option as { routing?: Routing }).routing;
				return routing?.request ? { ...option, routing: withPresentation(routing) } : option;
			}),
		} as INodeProperties;
	});
}
