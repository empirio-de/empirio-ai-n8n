import { NodeHelpers, type IHttpRequestOptions } from 'n8n-workflow';
import { describe, expect, it } from 'vitest';

import { EmpirioAi } from '../nodes/EmpirioAi/EmpirioAi.node';
import { setIdempotencyKey } from '../nodes/EmpirioAi/GenericFunctions';

/**
 * `Idempotency-Key` is the node's only defence against a retried write being
 * applied twice, and the README promises it by name — so the properties it has
 * to hold are pinned here rather than left to the header simply existing.
 *
 * Two of them, and they pull in opposite directions:
 *
 * - the attempts of ONE write must carry the SAME key, because n8n's
 *   `Retry On Fail` re-runs the node, preSends included;
 * - two different writes must carry DIFFERENT keys, or the API collapses them
 *   into one change.
 *
 * The identity n8n exposes inside a preSend — execution, node, run index, item
 * index — separates exactly those two cases, and every test below is one axis
 * of it.
 */

interface ContextOptions {
	/** The resolved value of the `Idempotency Key` field. */
	idempotencyKey?: unknown;
	/** What `rawExpressions` hands back — the value as stored on the node. */
	stored?: unknown;
	executionId?: string | null;
	nodeId?: string;
	nodeName?: string;
	/**
	 * The node's type. n8n compiles a `usableAsTool` node into a synthetic type
	 * whose name is the original plus `Tool`, and that is what an AI Agent and an
	 * MCP Server Trigger run.
	 */
	nodeType?: string;
	/** The node's other parameters, resolved — what a model varies per tool call. */
	parameters?: Record<string, unknown>;
	runIndex?: number | null;
	itemIndex?: number;
	/** Model a context that cannot answer `getExecutionId` at all. */
	withoutExecutionId?: boolean;
}

function makeContext(options: ContextOptions = {}) {
	const stored = 'stored' in options ? options.stored : (options.idempotencyKey ?? '');
	const parameters = options.parameters ?? {};

	const context: Record<string, unknown> = {
		getNodeParameter: (
			name: string,
			fallback?: unknown,
			parameterOptions?: { rawExpressions?: boolean },
		) => {
			if (name !== 'idempotencyKey') return name in parameters ? parameters[name] : fallback;
			if (parameterOptions?.rawExpressions === true) return stored;
			return 'idempotencyKey' in options ? options.idempotencyKey : '';
		},
		getNode: () => ({
			id: options.nodeId ?? 'aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa',
			name: options.nodeName ?? 'empirio.ai',
			type: options.nodeType ?? '@empirio-ai/n8n-nodes-empirio-ai.empirioAi',
			parameters,
		}),
		getItemIndex: () => options.itemIndex ?? 0,
		getWorkflowDataProxy: () => ({
			$runIndex: options.runIndex === undefined ? 0 : options.runIndex,
		}),
	};

	if (options.withoutExecutionId !== true) {
		context.getExecutionId = () => options.executionId ?? '4711';
	}

	return context;
}

/** The same node, running as an AI tool rather than as a workflow step. */
function asTool(options: ContextOptions = {}): ContextOptions {
	return { nodeType: '@empirio-ai/n8n-nodes-empirio-ai.empirioAiTool', ...options };
}

async function keyFor(options: ContextOptions = {}): Promise<string | undefined> {
	const request = (await setIdempotencyKey.call(makeContext(options) as never, {
		url: '',
		headers: {},
	} as never)) as IHttpRequestOptions;

	return request.headers?.['Idempotency-Key'] as string | undefined;
}

describe('setIdempotencyKey — stable across the attempts of one write', () => {
	it('gives both attempts of a retried write the same key', async () => {
		// n8n re-runs the whole node on `Retry On Fail`, so this preSend runs
		// once per attempt against an unchanged context. Two calls model that.
		const context = makeContext();

		const first = (await setIdempotencyKey.call(context as never, {
			url: '',
			headers: {},
		} as never)) as IHttpRequestOptions;
		const second = (await setIdempotencyKey.call(context as never, {
			url: '',
			headers: {},
		} as never)) as IHttpRequestOptions;

		expect(first.headers?.['Idempotency-Key']).toBe(second.headers?.['Idempotency-Key']);
	});

	it('names the execution, the node, the pass and the item', async () => {
		expect(
			await keyFor({
				executionId: '512',
				nodeId: 'ffffffff-2222-4222-8222-ffffffffffff',
				runIndex: 3,
				itemIndex: 7,
			}),
		).toBe('n8n-512-ffffffff-2222-4222-8222-ffffffffffff-3-7');
	});

	it('stays inside the 128 characters the API accepts', async () => {
		const key = await keyFor({ executionId: '999999', runIndex: 65535, itemIndex: 65535 });

		expect((key ?? '').length).toBeLessThanOrEqual(128);
	});
});

describe('setIdempotencyKey — different across different writes', () => {
	it('separates two items of one node run', async () => {
		expect(await keyFor({ itemIndex: 0 })).not.toBe(await keyFor({ itemIndex: 1 }));
	});

	it('separates two passes of one node, which both start at item 0', async () => {
		// The Loop Over Items case. Without the run index these two would be the
		// same write as far as the API is concerned, and the second batch would
		// be deduplicated away.
		expect(await keyFor({ runIndex: 0, itemIndex: 0 })).not.toBe(
			await keyFor({ runIndex: 1, itemIndex: 0 }),
		);
	});

	it('separates two nodes of one execution', async () => {
		expect(await keyFor({ nodeId: 'aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa' })).not.toBe(
			await keyFor({ nodeId: 'bbbbbbbb-2222-4222-8222-bbbbbbbbbbbb' }),
		);
	});

	it('separates two nodes that differ only by name', async () => {
		// A workflow assembled by hand can arrive without node IDs; the name is
		// then the only thing left to tell two nodes apart.
		expect(await keyFor({ nodeId: '', nodeName: 'Create survey' })).not.toBe(
			await keyFor({ nodeId: '', nodeName: 'Publish survey' }),
		);
	});

	it('gives a manual re-run a new key', async () => {
		// Re-running a workflow by hand is a new intent, not a retry of the old
		// one, and n8n gives it a new execution ID.
		expect(await keyFor({ executionId: '512' })).not.toBe(await keyFor({ executionId: '513' }));
	});

	it('falls back to a random key when the execution cannot be identified', async () => {
		// A stable key that is *wrong* would merge unrelated writes, which is
		// worse than an unstable one. Nothing to derive from means no derivation.
		expect(await keyFor({ withoutExecutionId: true })).not.toBe(
			await keyFor({ withoutExecutionId: true }),
		);
		expect(await keyFor({ runIndex: null })).not.toBe(await keyFor({ runIndex: null }));
	});
});

/**
 * n8n runs a `usableAsTool` node through a different loop than the workflow
 * does, and the difference is one line: `makeHandleToolInvocation` takes
 * `const localRunIndex = runIndex++` **inside** its retry loop, where
 * `WorkflowExecute` fixes the run index outside it.
 *
 * So on this path the run index counts *attempts*. Measured live against an AI
 * Agent with `Retry On Fail`, the two attempts of one write went out as
 * `n8n-…-0-0` and `n8n-…-1-0` — two unrelated writes as far as the API is
 * concerned, and for `response:delete` in `mode: "rows"` a second delete of
 * re-ranked rows.
 *
 * What does hold still across the attempts of one tool call is the call's own
 * parameters: the model fills them in once, and every attempt resolves them to
 * the same values.
 */
describe('setIdempotencyKey — as an AI tool', () => {
	const call = (parameters: Record<string, unknown>, runIndex: number) =>
		keyFor(asTool({ parameters, runIndex }));

	it('gives both attempts of a retried tool call the same key, though the run index moved', async () => {
		const parameters = { resource: 'response', operation: 'delete', rowNumbers: '3,7' };

		expect(await call(parameters, 0)).toBe(await call(parameters, 1));
	});

	it('does not put the run index in the key at all', async () => {
		const key = await call({ resource: 'survey' }, 4);

		expect(key).toMatch(/^n8n-4711-aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa-t[0-9a-f]{32}$/);
	});

	it('separates two tool calls that ask for different writes', async () => {
		expect(await call({ operation: 'delete', rowNumbers: '3' }, 0)).not.toBe(
			await call({ operation: 'delete', rowNumbers: '7' }, 1),
		);
	});

	it('separates two tools of one execution', async () => {
		expect(await keyFor(asTool({ nodeId: 'aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa' }))).not.toBe(
			await keyFor(asTool({ nodeId: 'bbbbbbbb-2222-4222-8222-bbbbbbbbbbbb' })),
		);
	});

	it('separates two executions', async () => {
		expect(await keyFor(asTool({ executionId: '512' }))).not.toBe(
			await keyFor(asTool({ executionId: '513' })),
		);
	});

	it('reads a parameter set as a set, not as an order', async () => {
		// The parameters are rebuilt per call and their key order is not
		// promised, so the fingerprint has to be order-independent or two
		// attempts of one call could hash differently.
		expect(await keyFor(asTool({ parameters: { a: 1, b: { x: 1, y: 2 } } }))).toBe(
			await keyFor(asTool({ parameters: { b: { y: 2, x: 1 }, a: 1 } })),
		);
	});

	it('stays inside the 128 characters the API accepts', async () => {
		const key = await keyFor(
			asTool({
				executionId: '999999999999',
				parameters: { questions: 'x'.repeat(50_000) },
			}),
		);

		expect((key ?? '').length).toBeLessThanOrEqual(128);
	});

	it('still derives from the pass and the item when it is not a tool', async () => {
		expect(await keyFor({ runIndex: 2, itemIndex: 5 })).toBe(
			'n8n-4711-aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa-2-5',
		);
	});
});

/**
 * The other AI host is an **MCP Server Trigger**, and it has no execution to
 * name: `getExecutionId()` answers `undefined` there. Measured on that host,
 * `$execution.id` resolves to the literal string `'__UNKNOWN__'` instead — a
 * non-empty string that passes every emptiness test there is.
 *
 * A key built on it would be identical for every write of every workflow on the
 * host, forever, and the API would answer the second one from the record of the
 * first. That is the one outcome worse than a key that changes per attempt, so
 * this host gets a random key and the README says it is not retry-safe.
 */
describe('setIdempotencyKey — with no execution to name', () => {
	it('does not build a key on the placeholder execution ID', async () => {
		const first = await keyFor({ executionId: '__UNKNOWN__' });
		const second = await keyFor({ executionId: '__UNKNOWN__' });

		expect(first).not.toContain('__UNKNOWN__');
		expect(first).not.toBe(second);
	});

	it('does not build one on the placeholder as a tool either', async () => {
		const parameters = { resource: 'response', operation: 'delete' };
		const first = await keyFor(asTool({ executionId: '__UNKNOWN__', parameters }));
		const second = await keyFor(asTool({ executionId: '__UNKNOWN__', parameters }));

		expect(first).not.toContain('__UNKNOWN__');
		expect(first).not.toBe(second);
	});

	it('gives an MCP tool call a random key rather than a constant one', async () => {
		// Identical parameters, identical node, no execution: a content-derived
		// key would be the same string here and a year from now.
		const parameters = { resource: 'response', operation: 'delete', rowNumbers: '3,7' };

		expect(await keyFor(asTool({ withoutExecutionId: true, parameters }))).not.toBe(
			await keyFor(asTool({ withoutExecutionId: true, parameters })),
		);
	});
});

describe('setIdempotencyKey — saved explicit keys', () => {
	it('uses the key entered in the node, trimmed', async () => {
		expect(await keyFor({ idempotencyKey: '  order-4711  ' })).toBe('order-4711');
	});

	it('accepts a number, which an order ID often is', async () => {
		expect(await keyFor({ idempotencyKey: 4711, stored: '={{ $json.orderId }}' })).toBe('4711');
	});

	it('derives a key when the field was genuinely left blank', async () => {
		expect(await keyFor({ idempotencyKey: '', stored: '' })).toBe(
			'n8n-4711-aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa-0-0',
		);
	});

	it('refuses an expression that resolved to null', async () => {
		// The exact hole this field could least afford: the author asked for a
		// specific key, got nothing, and the write went out under a random one
		// behind a green node.
		await expect(
			keyFor({ idempotencyKey: null, stored: '={{ $json.orderId }}' }),
		).rejects.toThrow(/Idempotency Key/);
	});

	it('refuses an expression that resolved to undefined', async () => {
		await expect(
			keyFor({ idempotencyKey: undefined, stored: '={{ $json.orderId }}' }),
		).rejects.toThrow(/Idempotency Key/);
	});

	it('refuses an expression that resolved to blank text', async () => {
		await expect(keyFor({ idempotencyKey: '   ', stored: '={{ $json.orderId }}' })).rejects.toThrow(
			/Idempotency Key/,
		);
	});

	it('refuses a value that could never be a header', async () => {
		await expect(
			keyFor({ idempotencyKey: { id: 4711 }, stored: '={{ $json }}' }),
		).rejects.toThrow(/Idempotency Key/);
	});
});


describe('idempotency parameters are internal', () => {
	const description = new EmpirioAi().description;

	it('hides every key input while retaining saved values through n8n parameter resolution', () => {
		const fields = description.properties.filter((field) => field.name === 'idempotencyKey');
		expect(fields.length).toBeGreaterThan(0);
		for (const field of fields) {
			expect(field.type).toBe('hidden');
		}
		for (const stored of ['saved-write-123', '={{ $json.writeId }}']) {
			const resolved = NodeHelpers.getNodeParameters(
				description.properties,
				{ resource: 'survey', operation: 'update', idempotencyKey: stored },
				true, false, { typeVersion: 1 }, description,
			);
			expect(resolved?.idempotencyKey).toBe(stored);
		}
	});
});
