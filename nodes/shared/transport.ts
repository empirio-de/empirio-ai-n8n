import { randomUUID } from 'node:crypto';
import {
	NodeOperationError,
	type IDataObject,
	type IExecuteSingleFunctions,
	type IHookFunctions,
	type IHttpRequestMethods,
	type IHttpRequestOptions,
	type ILoadOptionsFunctions,
	type IWebhookFunctions,
} from 'n8n-workflow';

import { credentialTypeFor, REST_BASE_URL } from './constants';
import { readChoice } from './parameters';

/** Contexts from which the programmatic helper below may be called. */
export type EmpirioRequestContext =
	| IExecuteSingleFunctions
	| IHookFunctions
	| ILoadOptionsFunctions
	| IWebhookFunctions;

/**
 * Unwrap the REST v1 response envelope.
 *
 * Successful REST v1 payloads are wrapped as `{ ok: true, data: … }`. The
 * webhook-management endpoints document their payload at the top level, so
 * both shapes are accepted: the envelope is unwrapped when present, otherwise
 * the body is passed through unchanged. Failures never reach this function —
 * a non-2xx response is thrown by the HTTP helper before it returns.
 */
export function unwrapEnvelope(response: unknown): IDataObject {
	if (typeof response !== 'object' || response === null) {
		return {};
	}

	const body = response as IDataObject;
	if (body.ok === true && typeof body.data === 'object' && body.data !== null) {
		return body.data as IDataObject;
	}

	return body;
}

/** The REST base URL a credential names, without a trailing slash. */
export function restBaseUrl(credentials: IDataObject): string {
	return typeof credentials.baseUrl === 'string' && credentials.baseUrl.length > 0
		? credentials.baseUrl.replace(/\/+$/, '')
		: REST_BASE_URL;
}

/**
 * Perform an authenticated request against the empirio.ai REST API.
 *
 * Used by the trigger node's webhook lifecycle and by the option loaders. The
 * action node routes its requests declaratively and does not go through here;
 * its one custom operation (`InvitationCreate.ts`) shares {@link restBaseUrl}.
 */
export async function empirioApiRequest(
	this: EmpirioRequestContext,
	method: IHttpRequestMethods,
	endpoint: string,
	body?: IDataObject,
	qs?: IDataObject,
): Promise<IDataObject> {
	// Read as a choice: `credentialTypeFor` answers everything that is not
	// exactly `oAuth2` with the API-key type, so a mistyped or computed value
	// used to fetch the wrong credential and report it as a missing one.
	const authentication = readChoice(
		this,
		'authentication',
		'Authentication',
		['apiKey', 'oAuth2', 'oAuth2Auto'] as const,
		'apiKey',
	);
	const credentialType = credentialTypeFor(authentication);

	// The action node routes declaratively through `{{ $credentials.baseUrl }}`.
	// This helper has to read the same field rather than the constant, or the
	// two halves of the package disagree about where the API lives: the trigger
	// would register its webhook against the default host while the operations
	// talk to the one the credential names.
	const baseUrl = restBaseUrl(await this.getCredentials(credentialType));

	const headers: IDataObject = { Accept: 'application/json', 'X-Empirio-Client': 'n8n' };
	if (method !== 'GET') {
		// Every write on the REST API requires an idempotency key. The webhook
		// endpoints are additionally idempotent on `endpoint_url`, so a fresh
		// key per call is safe and keeps unrelated activations independent.
		headers['Idempotency-Key'] = randomUUID();
	}

	const options: IHttpRequestOptions = {
		method,
		url: `${baseUrl}${endpoint}`,
		headers,
		json: true,
	};

	if (body !== undefined) {
		options.body = body;
	}
	if (qs !== undefined) {
		options.qs = qs;
	}

	const response = await this.helpers.httpRequestWithAuthentication.call(
		this,
		credentialType,
		options,
	);

	return unwrapEnvelope(response);
}

/**
 * Read the survey ID out of the node's `surveyId` resource locator.
 *
 * `extractValue` already reduces the locator to its plain value; the string
 * branch keeps the helper correct if a workflow stores the parameter as a
 * bare ID.
 */
export function toSurveyId(context: EmpirioRequestContext, raw: unknown): string {
	if (typeof raw === 'string' && raw.length > 0) {
		return raw;
	}

	if (typeof raw === 'object' && raw !== null) {
		const value = (raw as IDataObject).value;
		if (typeof value === 'string' && value.length > 0) {
			return value;
		}
	}

	// A missing survey is the user not filling in a field, not the API
	// misbehaving — NodeApiError would present it as an upstream failure and
	// render `raw` as if it were a response body.
	throw new NodeOperationError(
		context.getNode(),
		'No survey selected',
		{ description: 'Choose a survey in the "Survey" field before running this node.' },
	);
}
