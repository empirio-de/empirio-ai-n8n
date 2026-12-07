import type { IDataObject, INodeProperties } from 'n8n-workflow';

/**
 * The settings of the three question types that collect files and dates:
 * `file-upload`, `booking` and `scheduling-poll`.
 *
 * Kept apart from `QuestionBuilder.ts` like the quiz fields in
 * `QuestionScoring.ts`: they are the same kind of thing — fields that belong to
 * a few types only — and the builder form, the Update builder and the
 * transformer all read them from here.
 *
 * Every value has a default on the server, so a field left out is never an
 * error. The limits mirror `server/_shared/question-schema/config-fields.ts`;
 * the parity test in `scripts/integration-contract-parity.test.ts` holds them
 * to the registry.
 */

export const FILE_UPLOAD_TYPES = ['file-upload'];
export const SCHEDULING_TYPES = ['booking', 'scheduling-poll'];

export const FILE_TYPE_VALUES = ['pdf', 'docx', 'image'] as const;
export const SLOT_INTERVALS = [10, 15, 20, 30, 60] as const;
export const WEEKDAY_VALUES = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] as const;
export const SLOT_MODES = ['datetime', 'date'] as const;

export const MAX_FILES_RANGE = { min: 1, max: 5 } as const;
export const CAPACITY_RANGE = { min: 1, max: 50 } as const;
export const NOTICE_HOURS_RANGE = { min: 0, max: 720 } as const;
export const WINDOW_DAYS_RANGE = { min: 1, max: 365 } as const;
const MAX_HOUR_RANGES = 3;
const MAX_EXCLUDED_DATES = 100;

const WEEKDAY_OPTIONS = [
	{ name: 'Friday', value: 'fri' },
	{ name: 'Monday', value: 'mon' },
	{ name: 'Saturday', value: 'sat' },
	{ name: 'Sunday', value: 'sun' },
	{ name: 'Thursday', value: 'thu' },
	{ name: 'Tuesday', value: 'tue' },
	{ name: 'Wednesday', value: 'wed' },
];

const REPLACES_AVAILABILITY =
	'Changing any availability field replaces the whole availability: the fields you do not add take their defaults.';

/**
 * The availability object of the two appointment types, `availability` in the
 * API, as a collection of its own: none of its fields depends on the question
 * type, only on one another (slot length and opening hours on the slot type,
 * the dates on the date range), and n8n reads those rules between siblings of
 * one collection. A rule hides rather than shows where the parent may be left
 * out, because a field left out takes the server's default.
 */
const availabilityFields: INodeProperties[] = [
	{
		displayName: 'Slot Type',
		name: 'mode',
		type: 'options',
		options: [
			{ name: 'Time Slots', value: 'datetime' },
			{ name: 'Whole Days', value: 'date' },
		],
		default: 'datetime',
		description: 'Whether participants pick a time on a day or a whole day',
	},
	{
		displayName: 'Slot Length',
		name: 'interval',
		type: 'options',
		options: SLOT_INTERVALS.map((minutes) => ({ name: `${minutes} Minutes`, value: minutes })),
		default: 30,
		displayOptions: { hide: { mode: ['date'] } },
		description: 'How long one time slot is',
	},
	{
		displayName: 'Weekdays',
		name: 'weekdays',
		type: 'multiOptions',
		options: WEEKDAY_OPTIONS,
		default: ['mon', 'tue', 'wed', 'thu', 'fri'],
		description: 'The days of the week that offer slots',
	},
	{
		displayName: 'Opening Hours',
		name: 'hours',
		type: 'string',
		default: '09:00-17:00',
		placeholder: 'e.g. 09:00-12:00, 13:00-17:00',
		displayOptions: { hide: { mode: ['date'] } },
		description:
			'Up to three time ranges per day, separated by commas, each as HH:MM-HH:MM on a 5-minute step. A slot fits inside one range.',
	},
	{
		displayName: 'Date Range',
		name: 'window',
		type: 'collection',
		placeholder: 'Add Field',
		default: {},
		description: 'The days that offer slots: the next days from today on, or the days between two dates',
		options: [
			{
				// The web UI's choice between the two shapes of `window`; no API key of its own.
				displayName: 'Range',
				name: 'type',
				type: 'options',
				options: [
					{ name: 'Fixed Dates', value: 'fixed' },
					{ name: 'Next Days', value: 'rolling' },
				],
				default: 'rolling',
				description: 'Offer the next days from today on, or the days between two dates',
			},
			{
				displayName: 'Days Ahead',
				name: 'days',
				type: 'number',
				default: 28,
				typeOptions: { minValue: WINDOW_DAYS_RANGE.min, maxValue: WINDOW_DAYS_RANGE.max },
				displayOptions: { hide: { type: ['fixed'] } },
				description: 'How many days from today on offer slots, between 1 and 365',
			},
			{
				displayName: 'First Date',
				name: 'from',
				type: 'dateTime',
				default: '',
				displayOptions: { show: { type: ['fixed'] } },
				description: 'The first day that offers slots. Only the date counts.',
			},
			{
				displayName: 'Last Date',
				name: 'to',
				type: 'dateTime',
				default: '',
				displayOptions: { show: { type: ['fixed'] } },
				description: 'The last day that offers slots, at most 366 days after the first. Only the date counts.',
			},
		],
	},
	{
		displayName: 'Excluded Dates',
		name: 'excluded',
		type: 'string',
		default: '',
		placeholder: 'e.g. 2026-12-24, 2026-12-31',
		description: 'Days without slots, as YYYY-MM-DD separated by commas (at most 100)',
	},
	{
		displayName: 'Time Zone Name or ID',
		name: 'timeZone',
		type: 'options',
		typeOptions: { loadOptionsMethod: 'getTimeZones' },
		default: '',
		description:
			'The time zone all times are in. Defaults to Europe/Berlin. Choose from the list, or specify an ID using an <a href="https://docs.n8n.io/code/expressions/">expression</a>.',
	},
];

/** The fields without visibility rules, so the Update builder can reuse them in a collection. */
const settingFields: Record<string, INodeProperties> = {
	fileTypes: {
		displayName: 'Accepted Files',
		name: 'fileTypes',
		type: 'multiOptions',
		options: [
			{ name: 'Image (JPEG, PNG)', value: 'image' },
			{ name: 'PDF', value: 'pdf' },
			{ name: 'Word (DOCX)', value: 'docx' },
		],
		default: ['pdf', 'docx', 'image'],
		description: 'Which files participants may upload. Each file may be up to 10 MB.',
	},
	maxFiles: {
		displayName: 'Maximum Files',
		name: 'maxFiles',
		type: 'number',
		default: 1,
		typeOptions: { minValue: MAX_FILES_RANGE.min, maxValue: MAX_FILES_RANGE.max },
		description: 'How many files a participant may attach, between 1 and 5',
	},
	availability: {
		displayName: 'Availability',
		name: 'availability',
		type: 'collection',
		placeholder: 'Add Field',
		default: {},
		description:
			'Slot type and length, weekdays, opening hours, date range, excluded dates and time zone. A field left out takes its default.',
		options: availabilityFields,
	},
	capacity: {
		displayName: 'Places per Slot',
		name: 'capacity',
		type: 'number',
		default: 1,
		typeOptions: { minValue: CAPACITY_RANGE.min, maxValue: CAPACITY_RANGE.max },
		description: 'How many participants may book the same slot, between 1 and 50',
	},
	minNoticeHours: {
		displayName: 'Minimum Notice (Hours)',
		name: 'minNoticeHours',
		type: 'number',
		default: 24,
		typeOptions: { minValue: NOTICE_HOURS_RANGE.min, maxValue: NOTICE_HOURS_RANGE.max },
		description: 'How many hours ahead a slot must be booked, between 0 and 720',
	},
	allowMultiple: {
		displayName: 'Allow Several Slots',
		name: 'allowMultiple',
		type: 'boolean',
		default: true,
		description: 'Whether a participant may mark several slots that suit them',
	},
};

/** Which types show a field. */
const VISIBILITY: Record<string, NonNullable<INodeProperties['displayOptions']>['show']> = {
	fileTypes: { type: FILE_UPLOAD_TYPES },
	maxFiles: { type: FILE_UPLOAD_TYPES },
	availability: { type: SCHEDULING_TYPES },
	capacity: { type: ['booking'] },
	minNoticeHours: { type: ['booking'] },
	allowMultiple: { type: ['scheduling-poll'] },
};

/** Where each field applies, said in the Update builder, which cannot hide a field per type. */
const APPLIES_TO: Record<string, string> = {
	fileTypes: 'File upload questions only.',
	maxFiles: 'File upload questions only.',
	availability: `Appointment booking and scheduling poll questions only. ${REPLACES_AVAILABILITY}`,
	capacity: 'Appointment booking questions only.',
	minNoticeHours: 'Appointment booking questions only.',
	allowMultiple: 'Scheduling poll questions only.',
};

/** The question form's settings fields, each shown only for the types it belongs to. */
export const questionSettingsFields: INodeProperties[] = Object.values(settingFields).map(
	(field) => ({ ...field, displayOptions: { show: VISIBILITY[field.name] } }),
);

/** The parameter names, for reading one Update-builder row as top-level parameters. */
export const QUESTION_SETTINGS_PARAMETERS = Object.keys(settingFields);

/** The same fields as options of the Update builder's "Update Fields" collection. */
export const questionSettingsUpdateFields: INodeProperties[] = Object.values(settingFields).map(
	(field) => ({
		...field,
		description: `${String(field.description).replace(/\.?$/, '.')} ${APPLIES_TO[field.name]}`,
	}),
);

type Fail = (message: string, description?: string) => never;

const present = (value: unknown): boolean =>
	value !== undefined && value !== null && !(typeof value === 'string' && value.trim() === '');

function integerIn(
	value: unknown,
	range: { min: number; max: number },
	label: string,
	fail: Fail,
): number {
	const number = Number(value);
	if (!Number.isInteger(number) || number < range.min || number > range.max) {
		fail(`"${label}" must be a whole number between ${range.min} and ${range.max}`);
	}
	return number;
}

function choices<T extends string>(
	value: unknown,
	allowed: readonly T[],
	label: string,
	fail: Fail,
): T[] {
	const list = Array.isArray(value)
		? value.map((entry) => String(entry).trim())
		: String(value).split(',').map((entry) => entry.trim());
	const picked = list.filter((entry) => entry.length > 0);
	const unknown = picked.filter((entry) => !(allowed as readonly string[]).includes(entry));
	if (unknown.length > 0) fail(`"${label}" contains the unknown value "${unknown[0]}"`);
	if (picked.length === 0) fail(`"${label}" needs at least one entry`);
	// The API stores each list in its canonical order, so it is sent that way.
	return allowed.filter((entry) => picked.includes(entry));
}

/** `2026-10-29`, also when a date picker hands over `2026-10-29T00:00:00`. */
function dateKey(value: unknown, label: string, fail: Fail): string {
	const match = /^(\d{4}-\d{2}-\d{2})(?:$|[T ])/.exec(String(value).trim());
	if (!match) fail(`"${label}" must be a date as YYYY-MM-DD`);
	return match![1];
}

function hourRanges(value: unknown, fail: Fail): Array<{ from: string; to: string }> {
	const ranges = String(value)
		.split(',')
		.map((part) => part.trim())
		.filter((part) => part.length > 0)
		.map((part) => {
			const match = /^(\d{2}:\d{2})\s*[-–]\s*(\d{2}:\d{2})$/.exec(part);
			if (!match) fail(`"Opening Hours" has the range "${part}", which is not HH:MM-HH:MM`);
			return { from: match![1], to: match![2] };
		});
	if (ranges.length === 0) fail('"Opening Hours" needs at least one range');
	if (ranges.length > MAX_HOUR_RANGES) fail(`"Opening Hours" takes at most ${MAX_HOUR_RANGES} ranges`);
	return ranges;
}

/**
 * The availability object from whichever of its fields the Availability
 * collection carries. `undefined` when none: the server then uses its default
 * availability.
 *
 * Checked here only as far as the form can go wrong — a range written the
 * wrong way round or an unknown time zone are refused by the API with the
 * path of the offending key.
 */
function availabilityFrom(raw: unknown, fail: Fail): IDataObject | undefined {
	if (raw === undefined || raw === null || raw === '') return undefined;
	if (typeof raw !== 'object' || Array.isArray(raw)) fail('"Availability" has to be a collection of fields');
	const source = raw as IDataObject;
	const availability: IDataObject = {};
	const mode = present(source.mode) ? choices(source.mode, SLOT_MODES, 'Slot Type', fail)[0] : undefined;
	if (mode !== undefined) availability.mode = mode;
	const timed = mode !== 'date';
	if (timed && present(source.interval)) {
		const interval = Number(source.interval);
		if (!(SLOT_INTERVALS as readonly number[]).includes(interval)) {
			fail(`"Slot Length" must be one of ${SLOT_INTERVALS.join(', ')} minutes`);
		}
		availability.interval = interval;
	}
	if (present(source.weekdays)) availability.weekdays = choices(source.weekdays, WEEKDAY_VALUES, 'Weekdays', fail);
	if (timed && present(source.hours)) availability.hours = hourRanges(source.hours, fail);

	const range = (source.window ?? {}) as IDataObject;
	if (typeof range !== 'object' || Array.isArray(range)) fail('"Date Range" has to be a collection of fields');
	const fixed = range.type === 'fixed' || (range.type === undefined && present(range.from));
	if (fixed) {
		if (!present(range.from) || !present(range.to)) {
			fail('"Fixed Dates" needs both "First Date" and "Last Date"');
		}
		availability.window = {
			from: dateKey(range.from, 'First Date', fail),
			to: dateKey(range.to, 'Last Date', fail),
		};
	} else if (present(range.days)) {
		availability.window = { days: integerIn(range.days, WINDOW_DAYS_RANGE, 'Days Ahead', fail) };
	}
	if (present(source.excluded)) {
		const dates = String(source.excluded)
			.split(',')
			.map((part) => part.trim())
			.filter((part) => part.length > 0)
			.map((part) => dateKey(part, 'Excluded Dates', fail));
		if (dates.length > MAX_EXCLUDED_DATES) fail(`"Excluded Dates" takes at most ${MAX_EXCLUDED_DATES} dates`);
		availability.excluded = [...new Set(dates)].sort();
	}
	if (present(source.timeZone)) availability.time_zone = String(source.timeZone).trim();
	return Object.keys(availability).length > 0 ? availability : undefined;
}

/**
 * The API fields of the settings above, read from one question entry or from
 * the Update builder's collection, keyed by the API's own names. Fields of
 * other types are returned too; `ALLOWED_FIELDS_BY_TYPE` drops them.
 */
export function questionSettingsFrom(source: IDataObject, fail: Fail, type?: string): IDataObject {
	// With a type, only that type's fields are read: a value left behind on a
	// field the form no longer shows must not fail the question.
	const reads = (types: string[]): boolean => type === undefined || types.includes(type);
	const settings: IDataObject = {};
	if (reads(FILE_UPLOAD_TYPES)) Object.assign(settings, fileSettingsFrom(source, fail));
	if (reads(SCHEDULING_TYPES)) {
		const availability = availabilityFrom(source.availability, fail);
		if (availability !== undefined) settings.availability = availability;
	}
	if (reads(['booking'])) {
		if (present(source.capacity)) settings.capacity = integerIn(source.capacity, CAPACITY_RANGE, 'Places per Slot', fail);
		if (present(source.minNoticeHours)) {
			settings.min_notice_hours = integerIn(source.minNoticeHours, NOTICE_HOURS_RANGE, 'Minimum Notice (Hours)', fail);
		}
	}
	if (reads(['scheduling-poll'])) {
		if (typeof source.allowMultiple === 'boolean') settings.allow_multiple = source.allowMultiple;
		else if (present(source.allowMultiple)) fail('"Allow Several Slots" is neither on nor off');
	}
	return settings;
}

function fileSettingsFrom(source: IDataObject, fail: Fail): IDataObject {
	const settings: IDataObject = {};
	if (present(source.fileTypes)) settings.file_types = choices(source.fileTypes, FILE_TYPE_VALUES, 'Accepted Files', fail);
	if (present(source.maxFiles)) settings.max_files = integerIn(source.maxFiles, MAX_FILES_RANGE, 'Maximum Files', fail);
	return settings;
}
