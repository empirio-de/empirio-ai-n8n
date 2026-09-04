import type { INodeProperties, INodeParameters } from 'n8n-workflow';
import { NodeHelpers, traverseNodeParameters } from 'n8n-workflow';
import { describe, expect, it } from 'vitest';

import { EmpirioAi } from '../nodes/EmpirioAi/EmpirioAi.node';
import { setIdempotencyKey } from '../nodes/EmpirioAi/GenericFunctions';
import { findOperation, resolveRequest, visibleFields } from './helpers';

/**
 * `survey:revertDraft` is the second operation in the node that destroys data,
 * and the first whose loss is invisible afterwards: `response:delete` at least
 * leaves the survey's response list shorter, while a reverted draft looks
 * exactly like a survey nobody had edited yet. The published version, the public
 * link and the responses are untouched, so nothing on any read surface says the
 * work is gone.
 *
 * That is what the field text and the emitted item are for, and it is why both
 * are pinned here rather than left to review.
 */

const SURVEY_ID = '3f8d4b21-7a95-4c6e-89b1-2d5e7f1c9a34';
const { description: nodeDescription } = new EmpirioAi();
const { properties } = nodeDescription;

function field(name: string): INodeProperties {
	const found = properties.find((candidate) => candidate.name === name);
	if (found === undefined) throw new Error(`No field "${name}"`);
	return found;
}

describe('survey:revertDraft routing', () => {
	it('posts to the revert-draft endpoint of the selected survey', () => {
		expect(resolveRequest(properties, 'survey', 'revertDraft', { surveyId: SURVEY_ID })).toEqual({
			method: 'POST',
			url: `/surveys/${SURVEY_ID}/revert-draft`,
		});
	});

	it('sends an idempotency key, like every other write', () => {
		expect(findOperation(properties, 'survey', 'revertDraft').routing?.send?.preSend).toEqual([
			setIdempotencyKey,
		]);
	});

	/**
	 * No call an author can make hands the discarded draft back, so the response
	 * payload is the only account of what the revert cost that a workflow gets.
	 * `survey:delete` reduces its answer to `{ deleted: true }` because the API
	 * returns nothing else worth keeping; here the summary *is* the answer, so
	 * the envelope is unwrapped and nothing beyond it is dropped.
	 */
	it('emits the whole payload, which is the only account of what was discarded', () => {
		expect(findOperation(properties, 'survey', 'revertDraft').routing?.output?.postReceive).toEqual(
			[{ type: 'rootProperty', properties: { property: 'data' } }],
		);
	});

	it('offers the survey locator and the idempotency key, and nothing else', () => {
		const names = visibleFields(properties, {
			resource: 'survey',
			operation: 'revertDraft',
		}).map((candidate) => candidate.name);

		expect(names).toContain('surveyId');
		expect(names).toContain('idempotencyKey');
		// No selector, no confirmation toggle, no filters: the operation takes
		// the whole draft of one survey and there is nothing else to choose.
		expect(names).not.toContain('deleteMode');
		expect(names).not.toContain('confirmDeleteAll');
		expect(names).not.toContain('output');
	});
});

/**
 * Every sentence below was a review finding on `response:delete` first: a
 * destructive operation whose text reads as harmless is how a workflow author
 * arrives at an irreversible call without knowing it is one.
 */
describe('survey:revertDraft field text', () => {
	const operationText = String(
		findOperation(properties, 'survey', 'revertDraft').description ?? '',
	);
	const noticeText = String(field('revertDraftNotice').displayName);
	const allText = `${operationText}\n${noticeText}`;

	/**
	 * "Resets the draft" is the wording this must not have. A reset reads as
	 * returning something to a known good state at no cost; what happens is that
	 * unpublished work is destroyed and nothing the author can call returns it.
	 *
	 * The last assertion corrects an overshoot in the opposite direction, which
	 * this test used to hold in place. The text claimed the draft "is not kept
	 * anywhere", and that is false: `survey_working_drafts` carries a database
	 * trigger that copies the outgoing snapshot into a service-role-only
	 * revision table. It is throttled to one capture per survey per 30 seconds,
	 * so it is a best-effort operator net rather than an undo — but a flat claim
	 * that no copy exists anywhere sent people away from the only net there is.
	 * State what the author can act on, which is that no call of theirs returns
	 * the draft, and pin the overclaim negative so it cannot come back.
	 */
	it('says the unpublished work is discarded and that nothing the author can call returns it', () => {
		expect(allText).toMatch(/\bdiscard(?:s|ed|ing)?\b/i);
		expect(allText).toMatch(/unpublished/i);
		expect(allText).toMatch(
			/cannot be recovered|not recoverable|no way back|brings (?:it|the draft|the discarded work) back/i,
		);
		expect(allText).not.toMatch(/\bresets? the draft\b/i);
		expect(allText).not.toMatch(
			/not (?:kept|stored|held|retained) anywhere|kept nowhere|stored nowhere/i,
		);
	});

	/**
	 * The operation is not an undo of the last edit. An author who reads it as
	 * one reverts a week of work expecting to lose an afternoon.
	 */
	it('says it is every unpublished change, not the last one', () => {
		expect(noticeText).toMatch(/every unpublished change|all unpublished|not just the last/i);
	});

	/**
	 * The other half of the same sentence, and the reason this is *not* as bad as
	 * `survey:delete`: the live survey keeps running. Leaving it out invites the
	 * opposite mistake — an author who avoids the operation because they think it
	 * takes the survey down.
	 */
	it('says the published survey, its link and its responses are untouched', () => {
		expect(noticeText).toMatch(/published/i);
		expect(noticeText).toMatch(/respons/i);
		expect(noticeText).toMatch(/untouched|unaffected|keeps? running|not affected/i);
	});

	/**
	 * A never-published survey answers `400` rather than emptying its draft. The
	 * API names both ways on; discovering that from an error is the outcome this
	 * text exists to prevent.
	 */
	it('says a never-published survey is refused, and names both ways on', () => {
		expect(noticeText).toMatch(/never been published|never published/i);
		expect(noticeText).toMatch(/\brefus(?:e|es|ed|al)\b|\b400\b/i);
		expect(noticeText).toMatch(/publish/i);
		expect(noticeText).toMatch(/delete|remove/i);
	});

	/**
	 * `discarded: false` is a success. Read as a failure it sends an author
	 * looking for a fault that is not there, or worse, retrying.
	 */
	it('says a draft that already matched is a success, not a failure', () => {
		expect(noticeText).toMatch(/discarded/);
		expect(noticeText).toMatch(/false/);
		expect(noticeText).toMatch(/success|not a failure|nothing to discard/i);
	});

	it('says equal question counts can still contain detailed changes', () => {
		expect(noticeText).toMatch(/snapshot sizes/i);
		expect(noticeText).toMatch(/equal counts.*added, removed or modified/i);
	});
});

/**
 * What the operation publishes to a model.
 *
 * n8n builds a tool schema by walking the node's *stored* parameter values for
 * `$fromAI()` calls (`getSchema` in
 * `n8n-core/.../utils/create-node-as-tool.js`), after n8n has dropped every
 * parameter the resolved `displayOptions` do not display
 * (`NodeHelpers.getNodeParameters` with `returnNoneDisplayed: false`). Both
 * steps are run here rather than described, so this is the real schema build and
 * not a re-implementation of it.
 *
 * `noDataExpression` does **not** appear in either step: it is a property of the
 * parameter *definition* and the walk reads stored values, so a workflow whose
 * stored parameters already hold `$fromAI` expressions publishes them whatever
 * the definition says. `displayOptions` is the only thing that keeps a field
 * out — which is why the count below is a fact about this operation's field set
 * and not about how its fields are declared.
 */
describe('survey:revertDraft as an AI tool', () => {
	/** Every leaf parameter the node declares, dotted through its collections. */
	function leafNames(fields: INodeProperties[], prefix = ''): string[] {
		return fields.flatMap((property) => {
			const full = prefix ? `${prefix}.${property.name}` : property.name;
			if (property.type === 'collection' || property.type === 'fixedCollection') {
				return leafNames((property.options ?? []) as INodeProperties[], full);
			}
			return property.type === 'notice' ? [] : [full];
		});
	}

	function assign(target: Record<string, unknown>, dotted: string, value: unknown): void {
		const parts = dotted.split('.');
		let node = target;
		for (const part of parts.slice(0, -1)) {
			node[part] = (node[part] as Record<string, unknown>) ?? {};
			node = node[part] as Record<string, unknown>;
		}
		node[parts[parts.length - 1]] = value;
	}

	/**
	 * The ceiling: every field of the node filled with a `$fromAI()` call, then
	 * the author's pins applied on top. What survives the display pruning is what
	 * a model can reach on such a node.
	 */
	function publishedInputs(pinned: Record<string, unknown>): string[] {
		const stored: Record<string, unknown> = {};
		for (const name of leafNames(properties)) {
			const key = name.split('.').pop() as string;
			assign(stored, name, `={{ $fromAI('${key}', '', 'string') }}`);
		}
		// `authentication` is pinned on every case rather than counted. It picks
		// which of the two credentials the node uses and is set when the
		// credential is attached, so a real node always stores a literal there —
		// which is why it does not appear in the README's measured table either.
		// Left model-fillable it does publish, and the counts below all rise by
		// one; that is a fact about the node, not about this operation.
		assign(stored, 'authentication', 'apiKey');
		for (const [name, value] of Object.entries(pinned)) assign(stored, name, value);

		const displayed = NodeHelpers.getNodeParameters(
			properties,
			stored as INodeParameters,
			false,
			false,
			{ typeVersion: 1 },
			nodeDescription,
		);

		const collected: Array<{ key: string }> = [];
		traverseNodeParameters(displayed, collected);
		return [...new Set(collected.map((argument) => argument.key))].sort();
	}

	/**
	 * Calibration. The README publishes a measured table for `response:delete`
	 * — nine inputs with the mode model-filled, three with it pinned to `ids`,
	 * three with it pinned to `all`. Reproducing those numbers here is what makes
	 * the assertion below evidence rather than an assumption about the helper.
	 */
	it('reproduces the input counts the README measured for Response → Delete', () => {
		expect(publishedInputs({ resource: 'response', operation: 'delete' })).toEqual([
			'confirmDeleteAll',
			'dateFrom',
			'dateTo',
			'deleteMode',
			'idempotencyKey',
			'includeIncompleteParticipations',
			'responseIds',
			'rowNumbers',
			'surveyId',
		]);
		expect(
			publishedInputs({ resource: 'response', operation: 'delete', deleteMode: 'ids' }),
		).toEqual(['idempotencyKey', 'responseIds', 'surveyId']);
		expect(
			publishedInputs({ resource: 'response', operation: 'delete', deleteMode: 'all' }),
		).toEqual(['confirmDeleteAll', 'idempotencyKey', 'surveyId']);
	});

	/**
	 * Two, and pinned as a set rather than a count: a field added to this
	 * operation later widens what an agent can drive, and the failure has to name
	 * it. There is no third input to add on purpose — see the comment on the
	 * operation in `SurveyDescription.ts` for why a confirmation toggle would not
	 * bound anything that pinning **Survey** does not already bound.
	 */
	it('publishes exactly the survey and the idempotency key to a model', () => {
		expect(publishedInputs({ resource: 'survey', operation: 'revertDraft' })).toEqual([
			'idempotencyKey',
			'surveyId',
		]);
	});

	/**
	 * The scope of the number above, which the test used never to measure.
	 *
	 * "Two inputs" and the README's "pinning the Survey field is the whole of
	 * the access control" are both true only while the node's stored
	 * **Operation** is a literal. The schema build reads stored *values*, so a
	 * node whose `operation` holds a `$fromAI` expression publishes `operation`
	 * itself as a model input — and `surveyId` and `idempotencyKey` come with
	 * it, because some operation in the resource displays them. A model handed
	 * such a node for `survey:get` can select `revertDraft` on it.
	 *
	 * `operation` and `resource` both carry `noDataExpression`, which keeps the
	 * editor from offering the "let the model define this parameter" button —
	 * and that is a guard-rail in the editor, not an access control, for exactly
	 * the reason stated at the top of this block: the walk never sees the
	 * definition. A workflow imported or built through the API stores whatever
	 * it likes.
	 *
	 * The counts are published in the README's measured table, so they are
	 * pinned here and have to move together.
	 */
	it('publishes the operation itself as soon as Operation is not pinned', () => {
		const resourceOnly = publishedInputs({ resource: 'survey' });
		expect(resourceOnly).toContain('operation');
		// Revert Draft's own two inputs are published alongside it, so choosing
		// the operation is the whole of what a model has left to do.
		expect(resourceOnly).toContain('surveyId');
		expect(resourceOnly).toContain('idempotencyKey');
		// 27 before the node gained the four `survey:create` settings the API had
		// always accepted (`additional_locales`, `hide_branding`, `master_locale`,
		// `multi_language_enabled`), the create-time `logic_rules` and
		// `translations` that make the one-call create reachable, the
		// `design.logo_url` patch on `survey:update`, `answer_filters` on both
		// exports, and the two run-window fields on create and update. Survey Get
		// has no client-side output projection, so it contributes no output fields.
		expect(resourceOnly).toHaveLength(33);

		const nothingPinned = publishedInputs({});
		expect(nothingPinned).toContain('resource');
		expect(nothingPinned).toContain('operation');
		expect(nothingPinned).toContain('surveyId');
		expect(nothingPinned).toContain('idempotencyKey');
		// 49 until the export was split into `exportCharts` and `exportResponses`:
		// `exportType` disappeared with the switch it drove, and the two format
		// fields it gated collapsed into the one `format` the catalog names.
		expect(nothingPinned).toHaveLength(45);
	});

	/**
	 * The same two as the node's other whole-survey writes, so the bounding
	 * control is the same one the README already names: pin **Survey**, and a
	 * tool call cannot reach a second survey.
	 */
	it('reaches no further than the node&apos;s other survey-scoped writes', () => {
		for (const operation of ['delete', 'publish', 'unpublish']) {
			expect(publishedInputs({ resource: 'survey', operation })).toEqual([
				'idempotencyKey',
				'surveyId',
			]);
		}
	});
});
