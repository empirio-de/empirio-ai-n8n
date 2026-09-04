import type { IDataObject, INodeProperties, INodePropertyOptions } from 'n8n-workflow';

/** One recorded outbound HTTP call made through the mocked n8n helpers. */
export interface RecordedRequest {
	credentialType: string;
	options: {
		method?: string;
		url?: string;
		body?: IDataObject;
		qs?: IDataObject;
		headers?: IDataObject;
	};
}

type Responder = (request: RecordedRequest) => unknown;

export interface MockContextOptions {
	parameters?: Record<string, unknown>;
	staticData?: IDataObject;
	webhookUrl?: string | undefined;
	workflowName?: string;
	/** Credential fields the code under test reads, notably `baseUrl`. */
	credentials?: IDataObject;
	respond?: Responder;
}

export interface MockContext {
	staticData: IDataObject;
	requests: RecordedRequest[];
	// The mocked context is handed to n8n node code through `.call(...)`, which
	// expects one of n8n's function interfaces. Only the members the code under
	// test touches are implemented.
	// eslint-disable-next-line @typescript-eslint/no-explicit-any
	context: any;
}

/**
 * Build a minimal stand-in for `IHookFunctions` / `IWebhookFunctions`,
 * recording every request the node makes and answering it with `respond`.
 */
export function createMockContext(options: MockContextOptions = {}): MockContext {
	const staticData: IDataObject = options.staticData ?? {};
	const parameters = options.parameters ?? {};
	const requests: RecordedRequest[] = [];

	const context = {
		getWorkflowStaticData: () => staticData,
		getNodeWebhookUrl: () =>
			'webhookUrl' in options ? options.webhookUrl : 'https://n8n.example.com/webhook/abc/webhook',
		// n8n addresses a collection member by its dotted path
		// (`options.includeUnanswered`) and resolves it through the collection's
		// value, so the mock does too — a guard that reads the dotted path must
		// see the option the test put in the collection.
		getNodeParameter: (name: string, fallback?: unknown) => {
			if (name in parameters) return parameters[name];

			const resolved = name
				.split('.')
				.reduce<unknown>(
					(value, key) =>
						typeof value === 'object' && value !== null
							? (value as Record<string, unknown>)[key]
							: undefined,
					parameters,
				);

			return resolved === undefined ? fallback : resolved;
		},
		getWorkflow: () => ({ name: options.workflowName ?? 'Survey workflow' }),
		getNode: () => ({ name: 'empirio.ai Trigger', type: '@empirio-ai/n8n-nodes-empirio-ai.empirioAiTrigger' }),
		getCredentials: async () => options.credentials ?? {},
		helpers: {
			httpRequestWithAuthentication: async (
				credentialType: string,
				requestOptions: RecordedRequest['options'],
			) => {
				const request: RecordedRequest = { credentialType, options: requestOptions };
				requests.push(request);
				return options.respond?.(request) ?? {};
			},
			returnJsonArray: (json: IDataObject | IDataObject[]) =>
				(Array.isArray(json) ? json : [json]).map((entry) => ({ json: entry })),
		},
	};

	return { staticData, requests, context };
}

/** Find the `operation` dropdown that belongs to a resource. */
function operationProperty(properties: INodeProperties[], resource: string): INodeProperties {
	const property = properties.find(
		(candidate) =>
			candidate.name === 'operation' &&
			(candidate.displayOptions?.show?.resource as string[] | undefined)?.includes(resource),
	);

	if (property === undefined) {
		throw new Error(`No operation dropdown found for resource "${resource}"`);
	}

	return property;
}

/**
 * Every operation a resource offers, in dropdown order.
 *
 * Exists so a rule about "every write" or "every single-survey read" can be
 * asserted over the operations that exist rather than over a list kept by hand
 * beside them — a list that goes stale silently, because a new operation makes
 * it incomplete without making it wrong.
 */
export function operationValues(properties: INodeProperties[], resource: string): string[] {
	return ((operationProperty(properties, resource).options ?? []) as INodePropertyOptions[]).map(
		(option) => String(option.value),
	);
}

/** Look up one operation option of a resource. */
export function findOperation(
	properties: INodeProperties[],
	resource: string,
	operation: string,
): INodePropertyOptions {
	const options = (operationProperty(properties, resource).options ??
		[]) as INodePropertyOptions[];
	const match = options.find((option) => option.value === operation);

	if (match === undefined) {
		throw new Error(`No operation "${operation}" on resource "${resource}"`);
	}

	return match;
}

/** List the fields whose `displayOptions` match the given parameter set. */
export function visibleFields(
	properties: INodeProperties[],
	parameters: Record<string, unknown>,
): INodeProperties[] {
	return properties.filter((property) => {
		const show = property.displayOptions?.show;
		if (show === undefined) {
			return true;
		}

		return Object.entries(show).every(([name, accepted]) =>
			(accepted as unknown[]).includes(parameters[name]),
		);
	});
}

/**
 * Resolve the small subset of n8n expression syntax the routing table uses:
 * a leading `=` plus `{{ $parameter.name }}` / `{{ $parameter["name"] }}`
 * placeholders. Anything else throws, so a more complex expression cannot slip
 * into the routing table without a test to cover it.
 */
export function resolveExpression(
	template: string,
	parameters: Record<string, unknown>,
): string {
	if (!template.startsWith('=')) {
		return template;
	}

	return template.slice(1).replace(/\{\{([^}]*)\}\}/g, (_match, rawExpression: string) => {
		const expression = rawExpression.trim();
		const dotted = /^\$parameter\.([A-Za-z0-9_]+)$/.exec(expression);
		const bracketed = /^\$parameter\["([A-Za-z0-9_]+)"\]$/.exec(expression);
		const name = dotted?.[1] ?? bracketed?.[1];

		if (name === undefined) {
			throw new Error(`Unsupported expression in routing table: {{${rawExpression}}}`);
		}

		return String(parameters[name]);
	});
}

/** Build the request method and URL an operation would send. */
export function resolveRequest(
	properties: INodeProperties[],
	resource: string,
	operation: string,
	parameters: Record<string, unknown> = {},
): { method: string; url: string } {
	const request = findOperation(properties, resource, operation).routing?.request;

	if (request?.method === undefined || request.url === undefined) {
		throw new Error(`Operation "${resource}:${operation}" has no request routing`);
	}

	return {
		method: request.method,
		url: resolveExpression(request.url, parameters),
	};
}
