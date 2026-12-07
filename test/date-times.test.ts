import type { IDataObject, IHttpRequestOptions, INodeProperties } from 'n8n-workflow';
import { describe, expect, it } from 'vitest';

import { EmpirioAi } from '../nodes/EmpirioAi/EmpirioAi.node';
import { setSettingsCardIntoBody } from '../nodes/EmpirioAi/ModeSettingsBody';
import { readInstant } from '../nodes/shared/parameters';
import { createMockContext } from './helpers';

const { properties } = new EmpirioAi().description;

/**
 * n8n's date picker stores `YYYY-MM-DDTHH:mm:ss` without an offset. Every
 * `dateTime` field the node sends is read in the workflow's time zone and sent
 * with that zone's offset, through `readInstant`.
 */
function context(parameters: Record<string, unknown> = {}, timezone = 'Europe/Berlin') {
	const mock = createMockContext({ parameters });
	mock.context.getTimezone = () => timezone;
	return mock.context;
}

const read = (value: unknown, timezone = 'Europe/Berlin', dates = true) =>
	readInstant(context({}, timezone), value, 'Date', { dates });

describe('readInstant', () => {
	it('adds the offset of the workflow time zone, summer time included', () => {
		expect(read('2026-01-15T09:00:00')).toBe('2026-01-15T09:00:00+01:00');
		expect(read('2026-07-15T09:00:00')).toBe('2026-07-15T09:00:00+02:00');
		expect(read('2026-07-04T12:00', 'America/New_York')).toBe('2026-07-04T12:00:00-04:00');
		expect(read('2026-12-04T12:00:00', 'America/New_York')).toBe('2026-12-04T12:00:00-05:00');
		expect(read('2026-01-01T00:00:00', 'Asia/Kolkata')).toBe('2026-01-01T00:00:00+05:30');
		expect(read('2026-01-01T00:00:00.250', 'UTC')).toBe('2026-01-01T00:00:00.250+00:00');
	});

	/**
	 * Both clock changes of 2026, east and west of UTC: [zone, the skipped
	 * night's date, the repeated night's date, the local hour both happen in,
	 * standard offset, summer offset]. A time in the skipped hour moves forward
	 * by it; a time in the repeated hour is its first occurrence (summer time),
	 * as Luxon reads it.
	 */
	const CHANGES: Array<[string, string, string, string, string, string]> = [
		['Europe/Berlin', '2026-03-29', '2026-10-25', '02', '+01:00', '+02:00'],
		['America/New_York', '2026-03-08', '2026-11-01', '01', '-05:00', '-04:00'],
		['America/Chicago', '2026-03-08', '2026-11-01', '01', '-06:00', '-05:00'],
		['America/St_Johns', '2026-03-08', '2026-11-01', '01', '-03:30', '-02:30'],
	];

	it.each(CHANGES)('follows both clock changes in %s', (zone, spring, autumn, repeatedHour, standard, summer) => {
		// The hour before the skipped one is standard time, the hour after it summer time.
		expect(read(`${spring}T01:30:00`, zone)).toBe(`${spring}T01:30:00${standard}`);
		expect(read(`${spring}T03:30:00`, zone)).toBe(`${spring}T03:30:00${summer}`);
		// 02:30 does not exist that night: it is the same moment as 03:30 summer time.
		expect(new Date(read(`${spring}T02:30:00`, zone)!).getTime()).toBe(
			new Date(`${spring}T03:30:00${summer}`).getTime(),
		);
		// The repeated hour reads as its first occurrence, which is still summer time.
		expect(read(`${autumn}T${repeatedHour}:30:00`, zone)).toBe(`${autumn}T${repeatedHour}:30:00${summer}`);
		// The hour after it is standard time again.
		expect(read(`${autumn}T03:30:00`, zone)).toBe(`${autumn}T03:30:00${standard}`);
	});

	it('passes offsets, bare dates, Date and Luxon values as they are, adding missing seconds', () => {
		expect(read('2026-12-01T09:00:00Z')).toBe('2026-12-01T09:00:00Z');
		expect(read('2026-12-01T09:00:00.5-03:00')).toBe('2026-12-01T09:00:00.5-03:00');
		expect(read('2026-12-24T09:00+01:00')).toBe('2026-12-24T09:00:00+01:00');
		expect(read('2026-12-24T09:00Z')).toBe('2026-12-24T09:00:00Z');
		expect(read('2026-12-01')).toBe('2026-12-01');
		expect(read(new Date('2026-12-01T08:00:00Z'))).toBe('2026-12-01T08:00:00.000Z');
		expect(read({ toISO: () => '2026-07-01T09:00:00.000+02:00' })).toBe('2026-07-01T09:00:00.000+02:00');
		expect(read('')).toBeUndefined();
		expect(read(undefined)).toBeUndefined();
	});

	it('refuses what is no date, an invalid Date or DateTime, and a bare date where a time is required', () => {
		expect(() => read('tomorrow')).toThrow(/"Date" has to be a date or a date and time/);
		expect(() => read(42)).toThrow(/"Date"/);
		expect(() => read('2026-12-01', 'Europe/Berlin', false)).toThrow(/has to be a date and time/);
		// `DateTime.fromISO($json.missing)` is an invalid DateTime whose toISO() is null.
		expect(() => read({ toISO: () => null, invalidExplanation: 'unparsable' })).toThrow(/invalid date and time/);
		expect(() => read(new Date('not a date'))).toThrow(/invalid date and time/);
	});
});

interface DateTimeField {
	path: string;
	field: INodeProperties;
}

/** Every `dateTime` parameter of the node, by its dotted path through collections. */
function dateTimeFields(fields: unknown[], prefix = ''): DateTimeField[] {
	return fields.flatMap((entry) => {
		const field = entry as INodeProperties & { values?: unknown[] };
		const path = prefix ? `${prefix}.${field.name}` : field.name;
		if (field.type === 'dateTime') return [{ path, field }];
		const nested = field.values ?? (Array.isArray(field.options) ? field.options : []);
		return dateTimeFields(nested, path);
	});
}

/** Read by a builder rather than routed: the run window, the results link filter, the booking days. */
const BUILDER_READ = [
	/\.schedule\.(startAt|endAt)$/,
	/\.results\.filter\.(dateFrom|dateTo)$/,
	/\.window\.(from|to)$/,
];

describe('every dateTime field', () => {
	const fields = dateTimeFields(properties);
	const routed = fields.filter(({ path }) => !BUILDER_READ.some((pattern) => pattern.test(path)));

	it('is routed through readInstant or read by a builder that calls it', () => {
		expect(fields.length).toBeGreaterThan(routed.length);
		for (const { path, field } of routed) {
			expect(field.routing?.send?.property, path).toMatch(/^(date_from|date_to|since)$/);
			expect(field.routing?.send?.preSend, path).toHaveLength(1);
		}
		// Get Many (3), Get Aggregates and Get Stats (2 each), both exports (2), Delete (2).
		expect(routed.map(({ path }) => path).sort()).toEqual(
			[
				...Array(4).fill('options.dateFrom'),
				...Array(4).fill('options.dateTo'),
				'options.since',
				'deleteOptions.dateFrom',
				'deleteOptions.dateTo',
			].sort(),
		);
	});

	it('sends its own picked time under its own key with the workflow offset, and nothing when empty', async () => {
		// A different day per field and collection, so a field reading another one's value fails.
		const parameters = {
			options: { dateFrom: '2026-07-01T09:00:00', dateTo: '2026-07-02T09:00:00', since: '2026-07-03T09:00:00' },
			deleteOptions: { dateFrom: '2026-07-04T09:00:00', dateTo: '2026-07-05T09:00:00' },
		};
		const expected: Record<string, [string, string]> = {
			'options.dateFrom': ['date_from', '2026-07-01T09:00:00+02:00'],
			'options.dateTo': ['date_to', '2026-07-02T09:00:00+02:00'],
			'options.since': ['since', '2026-07-03T09:00:00+02:00'],
			'deleteOptions.dateFrom': ['date_from', '2026-07-04T09:00:00+02:00'],
			'deleteOptions.dateTo': ['date_to', '2026-07-05T09:00:00+02:00'],
		};
		for (const { path, field } of routed) {
			const { type, property, preSend } = field.routing!.send!;
			const section = type === 'query' ? 'qs' : 'body';
			const [key, value] = expected[path];
			expect(property, path).toBe(key);
			const request = { url: '', [section]: { [key]: 'as n8n put it', other: 1 } } as IHttpRequestOptions;
			const sent = await preSend![0].call(context(parameters), request);
			expect(sent[section], path).toEqual({ [key]: value, other: 1 });

			// Empty in its own collection, filled in the other one: nothing is sent.
			const [collection] = path.split('.');
			const other = collection === 'options' ? 'deleteOptions' : 'options';
			const empty = { [collection]: { [field.name]: '' }, [other]: { [field.name]: '2026-07-09T09:00:00' } };
			const cleared = await preSend![0].call(
				context(empty),
				{ url: '', [section]: { [key]: '' } } as IHttpRequestOptions,
			);
			expect(cleared[section] as IDataObject, path).not.toHaveProperty(key);
		}
	});

	it('refuses a bare date for Since, which the API takes only as a date and time', async () => {
		const since = routed.find(({ path }) => path === 'options.since')!.field.routing!.send!.preSend![0];
		await expect(
			since.call(context({ options: { since: '2026-07-03' } }), { url: '', qs: {} } as IHttpRequestOptions),
		).rejects.toThrow(/"Since" has to be a date and time/);
		const dateFrom = routed.find(
			({ path, field }) => path === 'options.dateFrom' && field.routing?.send?.type === 'query',
		)!.field.routing!.send!.preSend![0];
		const sent = await dateFrom.call(context({ options: { dateFrom: '2026-07-03' } }), {
			url: '',
			qs: {},
		} as IHttpRequestOptions);
		expect(sent.qs).toEqual({ date_from: '2026-07-03' });
	});
});

describe('the run window', () => {
	async function schedule(variant: 'create' | 'update', value: IDataObject, timezone = 'Europe/Berlin') {
		const parent = variant === 'create' ? 'additionalFields' : 'updateFields';
		const result = await setSettingsCardIntoBody(`${parent}.settings.participation`, 'participation', variant).call(
			context({ [parent]: { settings: { participation: { schedule: value } } } }, timezone),
			{ url: '', body: {} } as IHttpRequestOptions,
		);
		return ((result.body as IDataObject).settings as IDataObject)?.participation;
	}

	it('sends picked start and end times with the workflow offset on Create and Update', async () => {
		expect(
			await schedule('create', { enabled: true, startAt: '2026-03-28T09:00:00', endAt: '2026-04-30T18:00:00' }),
		).toEqual({ schedule: { start_at: '2026-03-28T09:00:00+01:00', end_at: '2026-04-30T18:00:00+02:00' } });
		expect(await schedule('update', { startAt: '2026-12-01T08:00', endAt: '2026-12-31T23:59:59Z' }, 'UTC')).toEqual({
			schedule: { start_at: '2026-12-01T08:00:00+00:00', end_at: '2026-12-31T23:59:59Z' },
		});
	});

	it('keeps the literal null for removal and refuses a bare date', async () => {
		expect(await schedule('update', { startAt: 'null', endAt: '2026-07-01T12:00:00' })).toEqual({
			schedule: { start_at: null, end_at: '2026-07-01T12:00:00+02:00' },
		});
		await expect(schedule('update', { startAt: '2026-07-01' })).rejects.toThrow(/Start Date & Time/);
	});
});
