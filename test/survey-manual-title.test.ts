import { describe, expect, it } from 'vitest';
import type { IHttpRequestOptions } from 'n8n-workflow';

import { EmpirioAi } from '../nodes/EmpirioAi/EmpirioAi.node';
import {
	requireTitleInManualMode,
	setIdempotencyKey,
} from '../nodes/EmpirioAi/GenericFunctions';
import { createMockContext, findOperation, visibleFields } from './helpers';

/**
 * The API rejects a manual-mode create without `metadata.title` in its own
 * vocabulary. A node user never sees that path — they filled in a field called
 * "Title" — so the request must not leave the node in the first place. Both
 * halves of that promise are pinned here: the field is marked required in
 * Manual mode, and the guard catches what the required flag cannot see (an
 * expression evaluating to empty).
 */

const { properties } = new EmpirioAi().description;

async function runGuard(parameters: Record<string, unknown>): Promise<IHttpRequestOptions> {
	const { context } = createMockContext({ parameters });
	return await requireTitleInManualMode.call(context, { url: '' });
}

describe('survey:create manual title', () => {
	it('runs the guard before the idempotency key is spent', () => {
		const preSend = findOperation(properties, 'survey', 'create').routing?.send?.preSend;

		expect(preSend).toEqual([requireTitleInManualMode, setIdempotencyKey]);
	});

	it('rejects manual mode without a title, in the node vocabulary', async () => {
		await expect(runGuard({ mode: 'manual', title: '' })).rejects.toThrow(
			/Manual mode needs a title/,
		);
	});

	it('treats a whitespace-only title as missing', async () => {
		await expect(runGuard({ mode: 'manual', title: '   ' })).rejects.toThrow(
			/Manual mode needs a title/,
		);
	});

	it('lets a manual create through once a title is set', async () => {
		await expect(runGuard({ mode: 'manual', title: 'Customer Satisfaction Q1' })).resolves.toEqual(
			{ url: '' },
		);
	});

	it('never blocks AI mode, where the model supplies the title', async () => {
		await expect(runGuard({ mode: 'ai', title: '' })).resolves.toEqual({ url: '' });
	});

	it('marks Title required in Manual mode and optional in AI mode', () => {
		const titleField = (mode: string) =>
			visibleFields(properties, { resource: 'survey', operation: 'create', mode }).find(
				(field) => field.name === 'title',
			);

		expect(titleField('manual')?.required).toBe(true);
		expect(titleField('ai')?.required).toBeUndefined();
	});
});
