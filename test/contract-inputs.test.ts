import type { INodeProperties } from 'n8n-workflow';
import { describe, expect, it } from 'vitest';
import { folderFields } from '../nodes/EmpirioAi/FolderDescription';
import { requireFormatOfThisExport } from '../nodes/EmpirioAi/GenericFunctions';
import { invitationFields } from '../nodes/EmpirioAi/InvitationDescription';
import { responseFields } from '../nodes/EmpirioAi/ResponseDescription';
import { surveyFields } from '../nodes/EmpirioAi/SurveyDescription';
// A static JSON import, not `readFileSync`: `@n8n/community-nodes/no-restricted-imports`
// refuses `node:fs`/`node:path`/`node:url` anywhere in the package, because a
// community node verified for n8n Cloud may not reach the file system — and the
// rule covers the tests too. The repository-level parity suite keeps this
// standalone fixture aligned with the operation catalog.
import contractInputFixture from './fixtures/contract-inputs.json' with { type: 'json' };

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
 * The expectation comes from a committed fixture inside this package, so the
 * public mirror can lint and test without reaching back into the private
 * monorepo. `scripts/integration-contract-parity.test.ts` compares that fixture
 * with the operation catalog, while this suite compares it with the real n8n
 * declaration.
 *
 * The comparison is by the key that reaches the wire, not by the label n8n
 * shows. A parameter states its contract key in `routing.send.property` where
 * it has one; where it does not, the snake-cased parameter name *is* the
 * assertion, which covers `survey_id`, `idempotency_key`, `answer_filters`,
 * `response_ids` and `row_numbers`. A dotted property (`appearance.branding.primary_color`)
 * counts as its section, because that is the key the contract has.
 *
 * WHEN THIS FAILS an operation gained an input this node cannot send. Offer it,
 * or record it under `omits` with the reason.
 */

type ContractOperation = keyof typeof contractInputFixture;

function contractInputs(operation: ContractOperation): string[] {
	const names = contractInputFixture[operation] as string[] | undefined;
	// `folder_list` takes no input at all, so an empty list is a real answer.
	// A missing key is not.
	if (names === undefined) throw new Error(`Read no inputs for ${operation}`);
	return [...names].sort();
}

const contractKeyOf = (name: string): string => name.split('.')[0];
const snakeCase = (name: string): string =>
	name.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase();

function wireName(field: { name: string; routing?: unknown }): string {
	const property = (field.routing as { send?: { property?: unknown } } | undefined)?.send?.property;
	return contractKeyOf(typeof property === 'string' ? property : snakeCase(field.name));
}

function declaredInputs(resource: string, operation: string, expected: string[]): string[] {
	const names: string[] = [];
	const allFields = [
		...surveyFields,
		...responseFields,
		...invitationFields,
		...folderFields,
	] as INodeProperties[];
	for (const field of allFields) {
		const show = field.displayOptions?.show as Record<string, unknown[]> | undefined;
		if (Array.isArray(show?.resource) && !show.resource.includes(resource)) continue;
		if (Array.isArray(show?.operation) && !show.operation.includes(operation)) continue;

		if (
			Array.isArray(field.options) &&
			(field.type === 'collection' || field.type === 'fixedCollection')
		) {
			// The collection is a container; its options are the fields.
			for (const option of field.options as Array<{ name: string; routing?: unknown }>) {
				names.push(wireName(option));
			}
			continue;
		}
		names.push(wireName(field));
	}
	if (names.length === 0 && expected.length > 0) {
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
	contractOperation: ContractOperation;
	/**
	 * A field that reaches a contract key under another name, and what folds
	 * it. One field may reach several keys: Live Sessions sends `session_id`
	 * for one session and `session_ids` for several.
	 */
	aliases?: Record<string, string | string[]>;
	omits?: Record<string, string>;
}

/**
 * The Response Filters collection (`ResponseMetadata.ts`) reaches six keys:
 * Live Sessions (`sessionIds`) sends `session_id` for one session and
 * `session_ids` for several; URL Parameters, A/B Test Groups and A/B Test
 * Differences Seen are `url_params`, `ab_assignment` and `ab_seen` themselves.
 */
const RESPONSE_FILTER_ALIASES: Record<string, string | string[]> = {
	session_ids: ['session_id', 'session_ids'],
};

/** Paged by the node itself: Return All and Limit decide how far it follows. */
const PAGED = 'Followed automatically by the paginator. Return All and Limit decide how far.';

const SURFACES: Surface[] = [
	{
		label: 'survey:changeMode',
		resource: 'survey',
		operation: 'changeMode',
		contractOperation: 'survey_mode_update',
	},
	{
		label: 'response:exportResponses',
		resource: 'response',
		operation: 'exportResponses',
		contractOperation: 'responses_export',
		// `setAnswerFiltersIntoBody` (AnswerFilters.ts) folds the repeatable
		// Question/Match/Answer rows into `answer_filters`. The reader sees the
		// fixedCollection's row name, which is `filter`.
		aliases: { filter: 'answer_filters', ...RESPONSE_FILTER_ALIASES },
	},
	{
		label: 'response:exportCharts',
		resource: 'response',
		operation: 'exportCharts',
		contractOperation: 'responses_export_charts',
		aliases: { filter: 'answer_filters', ...RESPONSE_FILTER_ALIASES },
	},
	{
		label: 'response:delete',
		resource: 'response',
		operation: 'delete',
		contractOperation: 'responses_delete',
	},
	{
		label: 'response:exportFiles',
		resource: 'response',
		operation: 'exportFiles',
		contractOperation: 'responses_export_files',
	},
	{
		label: 'response:getAll',
		resource: 'response',
		operation: 'getAll',
		contractOperation: 'responses_list',
		aliases: RESPONSE_FILTER_ALIASES,
		omits: { offset: PAGED },
	},
	{
		label: 'response:getAggregates',
		resource: 'response',
		operation: 'getAggregates',
		contractOperation: 'responses_aggregates',
		aliases: { filter: 'answer_filters', ...RESPONSE_FILTER_ALIASES },
	},
	{
		label: 'response:getCrosstab',
		resource: 'response',
		operation: 'getCrosstab',
		contractOperation: 'responses_crosstab',
		aliases: RESPONSE_FILTER_ALIASES,
	},
	{
		label: 'survey:getStats',
		resource: 'survey',
		operation: 'getStats',
		contractOperation: 'responses_survey_stats',
		aliases: { filter: 'answer_filters', ...RESPONSE_FILTER_ALIASES },
	},
	{
		label: 'survey:create',
		resource: 'survey',
		operation: 'create',
		contractOperation: 'survey_create',
		omits: {
			pages:
				'Flexible page configuration is offered through REST and MCP; the no-code form does not manage page IDs or page registries.',
		},
	},
	{
		label: 'survey:update',
		resource: 'survey',
		operation: 'update',
		contractOperation: 'survey_edit',
		omits: {
			pages:
				'Flexible page configuration is offered through REST and MCP; the no-code form does not manage page IDs or page registries.',
		},
	},
	{
		label: 'survey:getAll',
		resource: 'survey',
		operation: 'getAll',
		contractOperation: 'survey_list',
		omits: { offset: PAGED },
	},
	...(
		[
			['get', 'survey_get'],
			['delete', 'survey_delete'],
			['duplicate', 'survey_duplicate'],
			['publish', 'survey_publish'],
			['unpublish', 'survey_unpublish'],
			['revertDraft', 'survey_revert_draft'],
		] as const
	).map(([operation, contractOperation]) => ({
		label: `survey:${operation}`,
		resource: 'survey',
		operation,
		contractOperation,
	})),
	{
		label: 'survey:moveToFolder',
		resource: 'survey',
		operation: 'moveToFolder',
		contractOperation: 'survey_move',
	},
	{
		label: 'invitation:getAll',
		resource: 'invitation',
		operation: 'getAll',
		contractOperation: 'invite_list',
	},
	{
		label: 'invitation:create',
		resource: 'invitation',
		operation: 'create',
		contractOperation: 'invite_create',
		// `invitationCreateBody` (Invitations.ts) folds the Invitations rows (`invites`, read
		// here by their row name), and each input item's Email and Label, into `invites`.
		aliases: { invite: 'invites', email: 'invites', label: 'invites' },
	},
	{
		label: 'invitation:update',
		resource: 'invitation',
		operation: 'update',
		contractOperation: 'invite_update',
	},
	{
		label: 'invitation:delete',
		resource: 'invitation',
		operation: 'delete',
		contractOperation: 'invite_delete',
	},
	{
		label: 'folder:getAll',
		resource: 'folder',
		operation: 'getAll',
		contractOperation: 'folder_list',
	},
	{
		label: 'folder:create',
		resource: 'folder',
		operation: 'create',
		contractOperation: 'folder_create',
	},
	{
		label: 'folder:update',
		resource: 'folder',
		operation: 'update',
		contractOperation: 'folder_update',
	},
	{
		label: 'folder:delete',
		resource: 'folder',
		operation: 'delete',
		contractOperation: 'folder_delete',
	},
];

describe('the node can send every input its operations accept', () => {
	it.each(SURFACES.map((surface) => [surface.label, surface] as const))('%s', (_label, surface) => {
		const expected = contractInputs(surface.contractOperation);
		const raw = declaredInputs(surface.resource, surface.operation, expected);
		const aliases = surface.aliases ?? {};
		const declared = new Set(raw.flatMap((name) => [aliases[name] ?? name].flat()));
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
				`${surface.contractOperation} accepts. Add the field, or record it ` +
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
		for (const [operation, format] of [
			['exportCharts', 'pptx'],
			['exportResponses', 'csv'],
		]) {
			const context = {
				getNode: () => ({ name: 'empirio.ai' }),
				getNodeParameter: (name: string) => (name === 'operation' ? operation : format),
			};
			const out = await (
				requireFormatOfThisExport as unknown as (this: unknown, o: unknown) => Promise<unknown>
			).call(context, { url: '/x' });
			expect(out).toEqual({ url: '/x' });
		}
	});

	it('reads a real declaration, so a silent parse failure cannot pass', () => {
		// Without this the reader could return an empty-ish set and every case
		// would agree with a contract it never compared against.
		expect(declaredInputs('response', 'exportResponses')).toContain('format');
		expect(declaredInputs('response', 'exportResponses')).toContain('survey_id');
		expect(declaredInputs('survey', 'create')).toContain('questions');
		expect(contractInputs('responses_export_charts')).toContain('format');
	});

	it('covers every operation of the fixture, and every operation of the fixture is covered', () => {
		expect(SURFACES.map((surface) => surface.contractOperation).sort()).toEqual(
			Object.keys(contractInputFixture).sort(),
		);
	});
});
