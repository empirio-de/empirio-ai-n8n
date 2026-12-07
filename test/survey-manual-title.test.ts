import { describe, expect, it } from 'vitest';
import type { IHttpRequestOptions } from 'n8n-workflow';

import { EmpirioAi } from '../nodes/EmpirioAi/EmpirioAi.node';
import { requireTitleInManualMode, setIdempotencyKey } from '../nodes/EmpirioAi/GenericFunctions';
import { createMockContext, findOperation } from './helpers';

/**
 * The API rejects a manual-mode create without `settings.general.title` in its own
 * vocabulary. A node user never sees that path — they filled in Settings →
 * General → Title — so the request must not leave the node in the first place. Both
 * halves of that promise are pinned here: the Settings help states the manual
 * requirement, and a preSend guard validates the actual nested value. A nested
 * required flag is deliberately avoided because n8n checks it against the root
 * path and blocks otherwise valid Create and Update workflows.
 */

const { properties } = new EmpirioAi().description;

async function runGuard({
	title,
	...parameters
}: Record<string, unknown>): Promise<IHttpRequestOptions> {
	const { context } = createMockContext({
		parameters: { ...parameters, additionalFields: { settings: { general: { title } } } },
	});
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
		await expect(runGuard({ mode: 'manual', title: 'Customer Satisfaction Q1' })).resolves.toEqual({
			url: '',
		});
	});

	it('never blocks AI mode, where the model supplies the title', async () => {
		await expect(runGuard({ mode: 'ai', title: '' })).resolves.toEqual({ url: '' });
	});

	it('offers the title in Settings → General only', () => {
		const parent = properties.find((field) => field.name === 'additionalFields')!;
		const settings = (parent.options as import('n8n-workflow').INodeProperties[]).find(
			(field) => field.name === 'settings',
		)!;
		const general = (settings.options as import('n8n-workflow').INodeProperties[]).find(
			(field) => field.name === 'general',
		)!;
		const title = (general.options as import('n8n-workflow').INodeProperties[]).find(
			(field) => field.name === 'title',
		);
		expect(title?.required).not.toBe(true);
		expect(title?.description).toContain('Required for manual');
		expect(properties.filter((field) => field.name === 'title')).toEqual([]);
	});
});
