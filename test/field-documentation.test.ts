import type { INodeProperties, INodePropertyOptions } from 'n8n-workflow';
import { describe, expect, it } from 'vitest';

import { EmpirioAi } from '../nodes/EmpirioAi/EmpirioAi.node';

/**
 * A structured field is documented by its description or it is not documented
 * at all.
 *
 * These four fields take a JSON object whose keys the node never validates and
 * the API accepts selectively. Where a description names the wrong shape, or
 * names none, the author's guess is silently discarded behind a `200` — one
 * measured case wrote no translations and reported success, another dropped
 * `headline` and `customButtonText` from a welcome page. Nothing in the node's
 * behaviour can catch that, so the description is the fix, and it is pinned
 * here so it cannot quietly drift back.
 */

const { properties } = new EmpirioAi().description;

/** Find one option of a `collection` field by name. */
function collectionOption(collection: string, option: string): INodeProperties {
	const parent = properties.find((candidate) => candidate.name === collection);
	const found = ((parent?.options ?? []) as INodeProperties[]).find(
		(candidate) => candidate.name === option,
	);

	if (found === undefined) {
		throw new Error(`No option "${option}" in collection "${collection}"`);
	}

	return found;
}

describe('Translations', () => {
	const field = collectionOption('updateFields', 'translations');

	/**
	 * The description used to read *"Per-locale translation patches keyed by
	 * question ID"*. Read the natural way that produces
	 * `{"<locale>": {"questions": {…}}}`, and the API's `translations` object is
	 * non-strict at its top level for those two keys — so the unknown locale key
	 * was stripped, an empty patch applied, and the call answered `200` with
	 * *"The draft already matched the requested state"*. Nothing was written and
	 * the node reported success.
	 */
	it('names the two top-level sections the API actually takes', () => {
		expect(field.description).toMatch(/metadata/);
		expect(field.description).toMatch(/questions/);
	});

	it('says the locale sits inside them, not around them', () => {
		expect(field.description).toMatch(/locale/i);
		// An example is what stops the reader reconstructing the nesting from
		// prose — this is the field where getting the nesting wrong is silent.
		expect(field.description).toMatch(/"metadata"\s*:/);
		expect(field.description).toMatch(/"questions"\s*:/);
	});

	/**
	 * The key list is the whole value of this description, so a key the API
	 * takes and the text omits is the same defect as a key the text invents.
	 * `status` was measured accepted on both a metadata locale and a question
	 * entry, and the API's own refusal message lists it — so an author who read
	 * an error learned of a key the node had hidden from them.
	 */
	it('names `status`, which both sections accept', () => {
		expect(field.description).toMatch(/`status`/);
	});

	/**
	 * `scale_labels` is the one key in the list that is not accepted on every
	 * question: on any type but `scale` it refuses the call. A list that reads
	 * as uniform is what sends an author to look for the typo instead.
	 */
	it('says `scale_labels` is scale-only', () => {
		expect(field.description).toMatch(/`scale_labels`[^.]*scale/i);
	});
});

describe('Welcome Page and End Page', () => {
	const pages = [
		{ collection: 'additionalFields', option: 'welcomePage' },
		{ collection: 'updateFields', option: 'welcomePage' },
		{ collection: 'additionalFields', option: 'endPage' },
		{ collection: 'updateFields', option: 'endPage' },
	];

	/**
	 * These four used to be JSON fields, and the tests here used to pin what
	 * their descriptions had to *say*: name every accepted key, name what an
	 * unknown one does, and point the reader who typed `headline` at `title`.
	 * That was the only defence available — the node never validated the object,
	 * so a guessed key was measured vanishing behind a `200`.
	 *
	 * They are collections now, which settles the same question structurally: an
	 * author picks keys from a list instead of typing them, so `headline` cannot
	 * be written and no prose has to warn about it. What is worth pinning is the
	 * thing prose could never guarantee — that the list offered is exactly the
	 * one the API takes. A key missing here is a feature quietly dropped; a key
	 * too many is a `400` on the whole request, which is what `strictSection`
	 * (`server/platform/_core/contracts/surveys.ts`) does with a name it does not
	 * know.
	 */
	const optionNames = (collection: string, option: string): string[] =>
		((collectionOption(collection, option).options ?? []) as INodeProperties[])
			.map((field) => field.name)
			.sort();

	it.each(pages)('is a collection on $collection / $option', ({ collection, option }) => {
		expect(collectionOption(collection, option).type).toBe('collection');
	});

	it.each(pages.filter((page) => page.option === 'welcomePage'))(
		'offers exactly the welcome-page keys on $collection',
		({ collection, option }) => {
			expect(optionNames(collection, option)).toEqual([
				'description',
				'enabled',
				'title',
				'titleAlignment',
			]);
		},
	);

	it.each(pages.filter((page) => page.option === 'endPage'))(
		'offers exactly the end-page keys on $collection',
		({ collection, option }) => {
			// The card's content, and its Settings dialog (`end_page.settings`).
			expect(optionNames(collection, option)).toEqual([
				'description',
				'enabled',
				'settings',
				'title',
				'titleAlignment',
			]);
			const dialog = (collectionOption(collection, option).options as INodeProperties[]).find(
				(field) => field.name === 'settings',
			)!;
			expect(((dialog.options ?? []) as INodeProperties[]).map((field) => field.name).sort()).toEqual([
				'buttonAction',
				'customButtonText',
				'customButtonUrl',
				'redirectDelaySeconds',
				'showDescription',
				'showTitle',
			]);
		},
	);

	/**
	 * The node spells these as the API keys in camelCase, as n8n's own nodes
	 * name their parameters; the API takes snake_case. The mapping is stated once, in the `setSectionIntoBody`
	 * call beside the fields — so what this checks is that nothing is left
	 * unmapped, which would send the node's own spelling and be refused by name.
	 */
	it.each(pages)('maps every key it offers on $collection / $option', ({ collection, option }) => {
		const field = collectionOption(collection, option);
		const preSend = field.routing?.send?.preSend ?? [];

		expect(preSend).toHaveLength(1);
		// The mapping table is captured in the closure, so it is read back the
		// only way it can be: by running the action and seeing what comes out.
		const body: Record<string, unknown> = {};
		// The end page's Settings dialog is its own object; Button and Redirect, and
		// what it shows, are pinned in tab-aligned-fields.test.ts.
		const keys = optionNames(collection, option).filter((name) => name !== 'settings');
		const collected: Record<string, unknown> = Object.fromEntries(keys.map((name) => [name, 'probe']));
		if (option === 'endPage') collected.settings = { showTitle: 'probe', showDescription: 'probe' };
		const context = {
			getNodeParameter: (name: string, fallback?: unknown) => (name === 'mode' ? fallback : collected),
			getNode: () => ({ name: 'test' }),
		};
		const requestOptions = { body } as never;

		const action = preSend[0] as (
			this: unknown,
			options: unknown,
		) => Promise<{ body: Record<string, Record<string, unknown>> }>;

		return action
			.call(context, requestOptions)
			.then((result: { body: Record<string, Record<string, unknown>> }) => {
				const section = option === 'welcomePage' ? 'welcome_page' : 'end_page';
				const sent = result.body[section];
				const dialog = (sent.settings ?? {}) as Record<string, unknown>;
				expect(Object.keys(sent).filter((key) => key !== 'settings')).toHaveLength(keys.length);
				expect(Object.keys(dialog)).toHaveLength(option === 'endPage' ? 2 : 0);
				// Every key that reaches the API is snake_case, never the node's own.
				for (const key of [...Object.keys(sent), ...Object.keys(dialog)]) {
					expect(key).toMatch(/^[a-z][a-z_]*$/);
				}
			});
	});
});

describe('Participation Language', () => {
	const language = (collectionOption('additionalFields', 'settings').options as INodeProperties[]).find(field => field.name === 'language')!;
	const field = (language.options as INodeProperties[]).find(field => field.name === 'masterLocale')!;

	it('offers automatic language and every supported locale as English dropdown options', () => {
		expect(field.type).toBe('options');
		expect(field.default).toBe('');
		expect(
			((field.options ?? []) as INodePropertyOptions[]).map(({ name, value }) => ({
				name,
				value,
			})),
		).toEqual([
			{ name: 'Automatic', value: '' },
			{ name: 'English (United States)', value: 'en-US' },
			{ name: 'English (United Kingdom)', value: 'en-GB' },
			{ name: 'German (Germany)', value: 'de-DE' },
			{ name: 'German (Austria)', value: 'de-AT' },
			{ name: 'German (Switzerland)', value: 'de-CH' },
			{ name: 'French', value: 'fr-FR' },
			{ name: 'Spanish', value: 'es-ES' },
			{ name: 'Italian', value: 'it-IT' },
			{ name: 'Dutch', value: 'nl-NL' },
			{ name: 'Turkish', value: 'tr-TR' },
			{ name: 'Greek', value: 'el-GR' },
			{ name: 'Finnish', value: 'fi-FI' },
			{ name: 'Swedish', value: 'sv-SE' },
			{ name: 'Norwegian (Bokmål)', value: 'nb-NO' },
			{ name: 'Danish', value: 'da-DK' },
			{ name: 'Polish', value: 'pl-PL' },
			{ name: 'Portuguese (Portugal)', value: 'pt-PT' },
			{ name: 'Czech', value: 'cs-CZ' },
			{ name: 'Hungarian', value: 'hu-HU' },
			{ name: 'Romanian', value: 'ro-RO' },
			{ name: 'Ukrainian', value: 'uk-UA' },
			{ name: 'Arabic', value: 'ar-SA' },
		]);
	});
});

/**
 * The three `Selected Rows` filters, and the field text around them.
 *
 * These are the only fields in the node whose value has to agree with a value
 * set on a *different* node — the `Get Many` that produced the row numbers —
 * and no code can check that agreement: n8n gives a node no way to read another
 * node's parameters. Measured with nothing checking it: a `Get Many` filtered by
 * `Date To` listed three responses, a delete fed its `row_number` for row 1 answered
 * `200 deleted_count: 1`, and the participation it removed was the newest
 * response in the survey — one the filter had kept out of the list. So the
 * description is the whole of the safeguard here, exactly as it is for the JSON
 * fields above, and it is pinned for the same reason.
 */
describe('Selected Rows filters', () => {
	const field = (name: string): INodeProperties => {
		const found = properties.find((candidate) => candidate.name === name);
		if (found === undefined) throw new Error(`No field "${name}"`);
		return found;
	};

	const filters = ['dateFrom', 'dateTo', 'includeIncompleteParticipations'];

	it.each(filters)('says %s has to match the Get Many the numbers came from', (option) => {
		const description = collectionOption('deleteOptions', option).description ?? '';

		expect(description).toMatch(/Get Many/);
		// What goes wrong when it does not match: the ranks move. A description
		// that only says what the filter selects is the one that shipped, and it
		// is what let the mismatch look like a correct configuration.
		expect(description).toMatch(/\brank/i);
	});

	/**
	 * The reader who never opens the collection is the one this is for, so the
	 * rule has to be on `Row Numbers` as well — the field they must fill.
	 */
	it('says on Row Numbers that a rank belongs to a filtered set', () => {
		const description = field('rowNumbers').description ?? '';

		expect(description).toMatch(/filtered/i);
		expect(description).toMatch(/Filters/);
		// The alternative, named at the point of the mistake rather than three
		// paragraphs away in the README.
		expect(description).toMatch(/`response_id`/);
	});

	/**
	 * `row_number` is newest-first under either sort order, so `Order` is *not* one
	 * of the values that has to be repeated. Saying so is what stops a careful
	 * reader adding a fourth filter that does not exist on this operation.
	 */
	it('says sort order is not part of the match', () => {
		expect(field('rowNumbers').description).toMatch(/order/i);
	});

	/**
	 * No filter of the three may be described as the safe one to leave off.
	 *
	 * A previous version of this text ranked them and certified `date_from` as
	 * incapable of renumbering, from a measurement that only looked at the
	 * submitted responses: ranks count newest-first, so trimming the old end
	 * does preserve *their* numbers. It does not preserve the list. Incomplete
	 * participations rank after every response, so their rank counts the
	 * responses in front of them, and `date_from` changes that count. Measured
	 * on six responses and two incomplete participations, both filters set on
	 * the `Get Many` and only `include_incomplete_participations` repeated on
	 * the delete:
	 *
	 *   incl=true, no date_from    rows 1-6 responses,  row 7 part_6nMY…  row 8 part_ES5v…
	 *   incl=true, date_from       rows 1-2 responses,  row 3 part_6nMY…  row 4 part_ES5v…
	 *   delete row_numbers=[3]     200 {"deleted_count":1,"unresolved_row_numbers":[]}
	 *                              -> DELTA destroyed, never in the list; row 3 survived
	 *
	 * So the assertion is inverted from what it used to be: the text must not
	 * offer any of them an exemption, whichever words it would use to do so.
	 * The literal old phrases are named because they are the ones that shipped,
	 * and this test exists to stop them coming back.
	 */
	it.each(filters)('does not certify %s as unable to renumber', (option) => {
		const description = collectionOption('deleteOptions', option).description ?? '';

		expect(description).not.toMatch(/cannot renumber|only shortens|keeps? the number/i);
		// "the one filter that …" / "the only filter that …" is the shape the
		// exemption took, and it reads as a licence to omit this one.
		expect(description).not.toMatch(/\bthe (?:one|only) filter\b/i);
	});

	/**
	 * `date_from` is the one a reader will reason their way into skipping, so
	 * it does not get to be merely un-exempted — it has to say the omission is
	 * unsafe, and `Row Numbers` and the notice have to name it alongside the
	 * other two rather than parenthesising it as harmless.
	 */
	it('tells the reader to repeat Date From as well', () => {
		const dateFrom = collectionOption('deleteOptions', 'dateFrom').description ?? '';
		const dateTo = collectionOption('deleteOptions', 'dateTo').description ?? '';
		const notice = String(field('rowNumbersFilterNotice').displayName);

		expect(dateFrom).toMatch(/Date From of the Get Many/);
		expect(dateFrom).toMatch(/deleted_count|never in yours|was never in/i);
		expect(dateTo).toMatch(/renumber/i);
		// The notice is what an author who never opens the collection reads, so
		// the list of values to repeat has to be complete there.
		expect(notice).toMatch(/Date From/);
		expect(notice).toMatch(/Date To/);
		expect(notice).toMatch(/Include Incomplete Participations/);
		expect(notice).not.toMatch(/Date From only/i);
	});

	/**
	 * The same collection carried a second false statement: that ranking the
	 * incomplete participations alongside the submitted ones makes them
	 * deletable by row number. It does not — `resolveResponseIdsByRowNumbers`
	 * ranks `unlocked_survey_responses` only, so a `part_…` row read off a list
	 * is unreachable by rank. Measured on the row the list showed at rank 7:
	 * `{"mode":"rows","row_numbers":[7]}` answered `400 No deletable responses
	 * matched provided row numbers/IDs` with and without the filter repeated,
	 * and `{"mode":"ids","response_ids":["part_6nMY…"]}` answered
	 * `200 deleted_count: 1`.
	 */
	it('says an incomplete participation is deletable only by ID', () => {
		const description =
			collectionOption('deleteOptions', 'includeIncompleteParticipations').description ?? '';

		expect(description).not.toMatch(/can therefore be deleted by (?:their|its) row number/i);
		expect(description).toMatch(/cannot be deleted by row number|only ever resolves/i);
		expect(description).toMatch(/Response IDs/);
	});

	/**
	 * `rows` is no longer where a node starts, and the prose has to carry that
	 * rather than leave it to the dropdown.
	 *
	 * The option text is the one sentence an author reads *before* choosing the
	 * mode, so it is where "choosing this is the act that opts into the hazard"
	 * belongs; the mode's own description is where "and here is the one you are
	 * leaving" belongs. Both used to read as a recommendation between two
	 * equally-available selectors, which is exactly what a default that had
	 * already been argued out in a comment could not communicate.
	 */
	it('reads Selected Rows as the opt-in and Response IDs as the default', () => {
		const options = (field('selection').options ?? []) as INodePropertyOptions[];
		const optionText = (value: string) =>
			String(options.find((option) => option.value === value)?.description ?? '');

		expect(optionText('rows')).toMatch(/opt-in/i);
		// Not merely labelled an opt-in: the sentence has to say what is being
		// opted into and where it is unsuitable.
		expect(optionText('rows')).toMatch(/unattended|watching/i);
		expect(optionText('ids')).toMatch(/\bthe default\b/i);
		expect(String(field('selection').description)).toMatch(/"Response IDs" is the default/);
	});
});
