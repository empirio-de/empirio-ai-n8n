import type { INodeExecutionData, INodeProperties, PostReceiveAction } from 'n8n-workflow';
import { describe, expect, it } from 'vitest';

import { presentApiError } from '../nodes/EmpirioAi/ApiErrors';
import { EmpirioAi } from '../nodes/EmpirioAi/EmpirioAi.node';
import { createMockContext } from './helpers';

const { properties } = new EmpirioAi().description;

type Action = (
	this: unknown,
	items: INodeExecutionData[],
	response: unknown,
) => Promise<INodeExecutionData[]>;
const action = presentApiError as unknown as Action;

interface RaisedError extends Error {
	description?: string;
	httpCode?: string;
}

async function raise(statusCode: number, body: unknown): Promise<RaisedError> {
	const { context } = createMockContext();
	const thrown = await action
		.call(context, [{ json: {} }], { statusCode, body, headers: {} })
		.then(() => undefined)
		.catch((error: RaisedError) => error);
	if (!thrown) throw new Error(`HTTP ${statusCode} was not raised`);
	return thrown;
}

const refusal = (code: string, message: string, context?: object) => ({
	ok: false,
	error: { code, message, ...(context ? { context } : {}) },
});

describe('every operation raises refusals through the shared presentation', () => {
	const operations = properties
		.filter((property) => property.name === 'operation')
		.flatMap(
			(property) =>
				(property.options ?? []) as Array<{ value: string; routing?: INodeProperties['routing'] }>,
		)
		.filter((option) => option.routing?.request);

	it('covers all 27 operations of the four resources', () => {
		expect(operations).toHaveLength(27);
	});

	it.each(operations.map((option) => [option.value, option] as const))(
		'%s requests with ignoreHttpStatusErrors and runs the presentation first',
		(_value, option) => {
			expect(option.routing?.request?.ignoreHttpStatusErrors).toEqual({
				ignore: true,
				except: [401],
			});
			expect(option.routing?.output?.postReceive?.[0]).toBe(presentApiError as PostReceiveAction);
			// Exactly once.
			expect(
				option.routing?.output?.postReceive?.filter((entry) => entry === presentApiError),
			).toHaveLength(1);
		},
	);
});

describe('presentApiError', () => {
	it('passes a successful response through unchanged', async () => {
		const { context } = createMockContext();
		const items = [{ json: { ok: true, data: { id: 'x' } } }];
		await expect(
			action.call(context, items, { statusCode: 200, body: {}, headers: {} }),
		).resolves.toBe(items);
	});

	it('puts a plan refusal in the headline, with the code and the next step below', async () => {
		const error = await raise(
			403,
			refusal(
				'plan_feature_required',
				'Session comparison requires the Plus plan. The survey owner is on the Free plan.',
			),
		);
		expect(error.message).toBe(
			'Session comparison requires the Plus plan. The survey owner is on the Free plan.',
		);
		expect(error.description).toMatch(/Ask the owner to upgrade/);
		expect(error.description).toContain('Error code: plan_feature_required.');
		expect(error.httpCode).toBe('403');
	});

	it('does the same for a publish blocked by plan features', async () => {
		const error = await raise(
			403,
			refusal(
				'plan_features_exceeded',
				'This survey uses features the Free plan does not include.',
			),
		);
		expect(error.message).toBe('This survey uses features the Free plan does not include.');
		expect(error.description).toContain('Error code: plan_features_exceeded.');
	});

	it.each(['forbidden', 'insufficient_scope'])(
		"keeps n8n's credential headline for a 403 %s and shows the API sentence below",
		async (code) => {
			const error = await raise(403, refusal(code, 'This token lacks the responses scope.'));
			expect(error.message).not.toBe('This token lacks the responses scope.');
			expect(error.message).toMatch(/credentials/i);
			expect(error.description).toBe('This token lacks the responses scope.');
			expect(error.httpCode).toBe('403');
		},
	);

	it('shows a validation refusal by its own sentence', async () => {
		const error = await raise(
			400,
			refusal('validation_error', 'Only answers to text and long-text questions can be hidden.'),
		);
		expect(error.message).toBe('Only answers to text and long-text questions can be hidden.');
		expect(error.description).toBe('Error code: validation_error.');
		expect(error.httpCode).toBe('400');
	});

	it('shows a conflict by its sentence and code alone', async () => {
		const error = await raise(
			409,
			refusal('conflict', 'The survey draft changed while this edit was being prepared.'),
		);
		expect(error.message).toBe('The survey draft changed while this edit was being prepared.');
		expect(error.description).toBe('Error code: conflict.');
	});

	it('keeps the HTTP code of a rate limit, so Retry On Fail behaves as before', async () => {
		const error = await raise(
			429,
			refusal('rate_limited', 'Rate limit exceeded. Retry in 20 seconds.'),
		);
		expect(error.message).toBe('Rate limit exceeded. Retry in 20 seconds.');
		expect(error.description).toContain('Error code: rate_limited.');
		expect(error.httpCode).toBe('429');
	});

	it("keeps n8n's headline when the response carries no readable message", async () => {
		const error = await raise(502, '<html>Bad gateway</html>');
		expect(error.message).not.toContain('<html>');
		expect(error.httpCode).toBe('502');
	});
});
