import type { INodeProperties } from 'n8n-workflow';
import { describe, expect, it } from 'vitest';
import { requireFormatOfThisExport } from '../nodes/EmpirioAi/GenericFunctions';
import { responseFields } from '../nodes/EmpirioAi/ResponseDescription';
import { surveyFields } from '../nodes/EmpirioAi/SurveyDescription';
// A static JSON import, not `readFileSync`: `@n8n/community-nodes/no-restricted-imports`
// refuses `node:fs`/`node:path`/`node:url` anywhere in the package, because a
// community node verified for n8n Cloud may not reach the file system — and the
// rule covers the tests too. Caught by `npm run lint` here, which is the check
// that gates Cloud verification.
import openapi from '../../../cli/src/generated/openapi.json' with { type: 'json' };

/**
 * Every input an operation accepts is reachable from this node, or the absence
 * is written down.
 *
 * The sibling half of `scripts/integration-contract-parity.test.ts`, which asks
 * the same of Make and Zapier. It lives here rather than there because the node
 * imports `NodeOperationError` — a value — from `n8n-workflow`, and that
 * package is installed under `integrations/n8n/node_modules`; the repository's
 * `test-node` CI job runs a root `npm ci` and would not resolve it. Reading the
 * declaration as text from the root instead was tried and abandoned:
 * `surveyId` arrives through a spread of `SurveyLocator`, and the reader lost
 * it without saying so.
 *
 * The expectation comes from `cli/src/generated/openapi.json`, which is
 * generated from the operation catalog and kept fresh by the CLI's own drift
 * guard. It is a committed JSON file imported directly, so the comparison
 * crosses no dependency boundary and no file-system call — the node package may
 * not make one.
 *
 * The comparison is by the key that reaches the wire, not by the label n8n
 * shows. A parameter states its contract key in `routing.send.property` where
 * it has one; where it does not, the snake-cased parameter name *is* the
 * assertion, which covers `survey_id`, `idempotency_key`, `answer_filters`,
 * `response_ids` and `row_numbers`. A dotted property (`design.primary_color`)
 * counts as its section, because that is the key the contract has.
 *
 * WHEN THIS FAILS an operation gained an input this node cannot send. Offer it,
 * or record it under `omits` with the reason.
 */

interface OpenApiOperation {
	parameters?: Array<{ name: string; in: string }>;
	requestBody?: { content?: Record<string, { schema?: { properties?: Record<string, unknown> } }> };
}

/** Path parameters, the idempotency header, and the request body, as one set. */
function contractInputs(method: string, route: string): string[] {
	const document = openapi as unknown as {
		paths: Record<string, Record<string, OpenApiOperation>>;
	};
	const operation = document.paths?.[route]?.[method];
	if (!operation) throw new Error(`No ${method.toUpperCase()} ${route} in the OpenAPI document`);

	const names = new Set<string>();
	for (const parameter of operation.parameters ?? []) {
		if (parameter.in === 'path') names.add(parameter.name);
		// `Idempotency-Key` travels as a header over REST and as a field everywhere
		// else; the node offers it as a field, so it is compared as one.
		if (parameter.in === 'header' && parameter.name === 'Idempotency-Key') {
			names.add('idempotency_key');
		}
	}
	for (const key of Object.keys(
		operation.requestBody?.content?.['application/json']?.schema?.properties ?? {},
	)) {
		names.add(key);
	}
	if (names.size === 0) throw new Error(`Read no inputs for ${method.toUpperCase()} ${route}`);
	return [...names].sort();
}

const contractKeyOf = (name: string): string => name.split('.')[0];
const snakeCase = (name: string): string => name.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase();

function wireName(field: { name: string; routing?: unknown }): string {
	const property = (field.routing as { send?: { property?: unknown } } | undefined)?.send?.property;
	return contractKeyOf(typeof property === 'string' ? property : snakeCase(field.name));
}

function declaredInputs(resource: string, operation: string): string[] {
	const names: string[] = [];
	for (const field of [...surveyFields, ...responseFields] as INodeProperties[]) {
		const show = field.displayOptions?.show as Record<string, unknown[]> | undefined;
		if (Array.isArray(show?.resource) && !show.resource.includes(resource)) continue;
		if (Array.isArray(show?.operation) && !show.operation.includes(operation)) continue;

		if (Array.isArray(field.options) && (field.type === 'collection' || field.type === 'fixedCollection')) {
			// The collection is a container; its options are the fields.
			for (const option of field.options as Array<{ name: string; routing?: unknown }>) {
				names.push(wireName(option));
			}
			continue;
		}
		names.push(wireName(field));
	}
	if (names.length === 0) {
		throw new Error(
			`No parameters visible for ${resource}:${operation} — the operation was renamed, or this ` +
				'reader is broken. Fix it rather than deleting the case.',
		);
	}
	return [...new Set(names)].sort();
}

interface Surface {
	label: string;
	resource: string;
	operation: string;
	method: string;
	route: string;
	/** A flat field that reaches a nested contract section, and what folds it. */
	aliases?: Record<string, string>;
	omits?: Record<string, string>;
}

const SURFACES: Surface[] = [
	{
		label: 'response:exportResponses',
		resource: 'response',
		operation: 'exportResponses',
		method: 'post',
		route: '/surveys/{survey_id}/responses/export/responses',
	},
	{
		label: 'response:exportCharts',
		resource: 'response',
		operation: 'exportCharts',
		method: 'post',
		route: '/surveys/{survey_id}/responses/export/charts',
	},
	{
		label: 'response:delete',
		resource: 'response',
		operation: 'delete',
		method: 'delete',
		route: '/surveys/{survey_id}/responses',
	},
	{
		label: 'survey:create',
		resource: 'survey',
		operation: 'create',
		method: 'post',
		route: '/surveys',
		// `setScheduleIntoBody` (GenericFunctions.ts) folds Schedule Start and
		// Schedule End into `schedule.start_at` / `.end_at`; `setCreateLogoIntoBody`
		// folds Logo URL into `design.logo_url`.
		aliases: { schedule_start: 'schedule', schedule_end: 'schedule', logo_url: 'design' },
	},
	{
		label: 'survey:update',
		resource: 'survey',
		operation: 'update',
		method: 'patch',
		route: '/surveys/{survey_id}',
		aliases: { schedule_start: 'schedule', schedule_end: 'schedule', logo_url: 'design' },
	},
];

describe('the node can send every input its operations accept', () => {
	it.each(SURFACES.map((surface) => [surface.label, surface] as const))('%s', (_label, surface) => {
		const expected = contractInputs(surface.method, surface.route);
		const raw = declaredInputs(surface.resource, surface.operation);
		const aliases = surface.aliases ?? {};
		const declared = new Set(raw.map((name) => aliases[name] ?? name));
		const omitted = surface.omits ?? {};

		const staleAliases = Object.keys(aliases).filter((name) => !raw.includes(name));
		expect(
			staleAliases,
			`${surface.label} aliases ${staleAliases.join(', ')}, which it no longer declares.`,
		).toEqual([]);

		const missing = expected.filter((name) => !declared.has(name) && !(name in omitted));
		expect(
			missing,
			`${surface.label} offers no way to send ${missing.join(', ')}, which ` +
				`${surface.method.toUpperCase()} ${surface.route} accepts. Add the field, or record it ` +
				'under `omits` here with the reason.',
		).toEqual([]);

		const stale = Object.keys(omitted).filter((name) => !expected.includes(name));
		expect(stale, `${surface.label} omits ${stale.join(', ')}, no longer accepted.`).toEqual([]);
	});

	// Both operations call the field `format`, which is the point of the split —
	// and the reason a value can outlive the operation that offered it. n8n
	// stores parameters by name, so switching Export Responses -> Export Charts
	// keeps `spss`. Measured with NodeHelpers.getNodeParameters before this guard
	// existed; the API would then refuse a field the author believes they set.
	it.each([
		['exportCharts', 'spss', 'Export Responses'],
		['exportResponses', 'pptx', 'Export Charts'],
	])('%s refuses a format left behind by the other export', async (operation, format, blames) => {
		const context = {
			getNode: () => ({ name: 'empirio.ai' }),
			getNodeParameter: (name: string) => (name === 'operation' ? operation : format),
		};
		const thrown = await (
			requireFormatOfThisExport as unknown as (this: unknown, o: unknown) => Promise<unknown>
		)
			.call(context, { url: '/x' })
			.then(() => null)
			.catch((error: Error & { description?: string }) => error);

		expect(thrown, 'the guard let a foreign format through').not.toBeNull();
		expect(thrown!.message).toContain(format);
		// The description is where n8n shows the cause, and naming the *other*
		// operation is the whole value: the author set this field and believes it.
		expect(thrown!.description).toContain(blames);
	});

	it('lets each export through with a format of its own', async () => {
		for (const [operation, format] of [['exportCharts', 'pptx'], ['exportResponses', 'csv']]) {
			const context = {
				getNode: () => ({ name: 'empirio.ai' }),
				getNodeParameter: (name: string) => (name === 'operation' ? operation : format),
			};
			const out = await (requireFormatOfThisExport as unknown as (this: unknown, o: unknown) => Promise<unknown>)
				.call(context, { url: '/x' });
			expect(out).toEqual({ url: '/x' });
		}
	});

	it('reads a real declaration, so a silent parse failure cannot pass', () => {
		// Without this the reader could return an empty-ish set and every case
		// would agree with a contract it never compared against.
		expect(declaredInputs('response', 'exportResponses')).toContain('format');
		expect(declaredInputs('response', 'exportResponses')).toContain('survey_id');
		expect(declaredInputs('survey', 'create')).toContain('questions');
		expect(contractInputs('post', '/surveys/{survey_id}/responses/export/charts')).toContain('format');
	});
});
