import { NodeHelpers, type IDataObject, type INodeParameters } from 'n8n-workflow';
import { describe, expect, it, vi } from 'vitest';

import { EmpirioAi } from '../nodes/EmpirioAi/EmpirioAi.node';
import { buildQuestionsIntoBody } from '../nodes/EmpirioAi/GenericFunctions';
import { questionEntryFields } from '../nodes/EmpirioAi/QuestionBuilder';
import { questionSettingsFrom } from '../nodes/EmpirioAi/QuestionSettings';
import { attachDownloadedFile, setExportFilesQuery } from '../nodes/EmpirioAi/ResponseFiles';
import { getTimeZones } from '../nodes/EmpirioAi/TimeZoneOptions';
import { buildFlatAnswers } from '../nodes/shared/flat-answers';
import { findOperation, publishedToolInputs, resolveRequest } from './helpers';

/**
 * File Upload, Appointment Booking and Scheduling Poll in the node: the builder
 * sends their settings under the API's names, the Update builder replaces the
 * availability as a whole, and Export Files turns the platform's named link
 * into binary data.
 */

async function build(entry: IDataObject): Promise<IDataObject> {
	const context = {
		getNodeParameter: (name: string, fallback?: unknown) => {
			if (name === 'questionInput') return 'builder';
			if (name === 'questionsBuilder') return { question: [entry] };
			return fallback;
		},
		getNode: () => ({ name: 'empirio.ai' }),
	};
	const request = await buildQuestionsIntoBody.call(context as never, { url: '' } as never);
	return ((request.body as IDataObject).questions as IDataObject[])[0];
}

const fail = (message: string): never => {
	throw new Error(message);
};

describe('the builder form', () => {
	const field = (name: string) => questionEntryFields.find((entry) => entry.name === name);
	const availability = (name: string) =>
		(field('availability')?.options as typeof questionEntryFields).find((entry) => entry.name === name);

	it('shows each setting only for its types', () => {
		expect(field('fileTypes')?.displayOptions?.show?.type).toEqual(['file-upload']);
		expect(field('maxFiles')?.displayOptions?.show?.type).toEqual(['file-upload']);
		expect(field('availability')?.displayOptions?.show?.type).toEqual(['booking', 'scheduling-poll']);
		expect(field('capacity')?.displayOptions?.show?.type).toEqual(['booking']);
		expect(field('minNoticeHours')?.displayOptions?.show?.type).toEqual(['booking']);
		expect(field('allowMultiple')?.displayOptions?.show?.type).toEqual(['scheduling-poll']);
	});

	it('names the availability fields after the API keys of `availability`', () => {
		expect((field('availability')?.options as typeof questionEntryFields).map((entry) => entry.name)).toEqual([
			'mode',
			'interval',
			'weekdays',
			'hours',
			'window',
			'excluded',
			'timeZone',
		]);
		expect((availability('window')?.options as typeof questionEntryFields).map((entry) => entry.name)).toEqual([
			'type',
			'days',
			'from',
			'to',
		]);
		// Slot length and opening hours mean nothing for whole-day slots.
		expect(availability('interval')?.displayOptions).toEqual({ hide: { mode: ['date'] } });
		expect(availability('hours')?.displayOptions).toEqual({ hide: { mode: ['date'] } });
	});

	it('applies the availability rules inside the question entry, as n8n resolves them', () => {
		const description = new EmpirioAi().description;
		const kept = (entry: IDataObject) =>
			(
				(
					NodeHelpers.getNodeParameters(
						description.properties,
						{
							resource: 'survey',
							operation: 'create',
							mode: 'manual',
							questionInput: 'builder',
							questionsBuilder: { question: [entry] },
						} as INodeParameters,
						false,
						false,
						{ typeVersion: 1 },
						description,
					) as IDataObject
				).questionsBuilder as IDataObject
			).question as IDataObject[];
		const availability = {
			mode: 'date',
			interval: 30,
			hours: '09:00-17:00',
			window: { type: 'fixed', days: 5, from: '2026-11-02', to: '2026-11-30' },
		};
		expect(kept({ type: 'scheduling-poll', question: 'Q', availability })[0].availability).toEqual({
			mode: 'date',
			window: { type: 'fixed', from: '2026-11-02', to: '2026-11-30' },
		});
		// A text question has no availability at all.
		expect(kept({ type: 'text', question: 'Q', availability })[0]).not.toHaveProperty('availability');
	});
});

describe('time zone pickers', () => {
	it('offer UTC first, then the runtime IANA list', async () => {
		const zones = (await getTimeZones()).map((option) => option.value);
		expect(zones[0]).toBe('UTC');
		expect(zones).toContain('Europe/Berlin');
		expect(zones.filter((zone) => zone === 'UTC')).toHaveLength(1);
	});

	it('feed the question setting and the export option, both left to the API default when empty', () => {
		const exportOptions = new EmpirioAi().description.properties.find(
			(property) =>
				property.name === 'options' &&
				property.displayOptions?.show?.operation?.includes('exportResponses'),
		);
		const exportZone = (exportOptions?.options as Array<{ name: string; type?: string }>).find(
			(option) => option.name === 'timeZone',
		) as (typeof questionEntryFields)[number];
		const questionZone = (
			questionEntryFields.find((entry) => entry.name === 'availability')?.options as typeof questionEntryFields
		).find((entry) => entry.name === 'timeZone');
		for (const zone of [questionZone, exportZone]) {
			expect(zone?.type).toBe('options');
			expect(zone?.typeOptions?.loadOptionsMethod).toBe('getTimeZones');
			expect(zone?.default).toBe('');
		}
		expect(exportZone.description).toMatch(/Defaults to UTC\./);
		expect(questionZone?.description).toMatch(/Defaults to Europe\/Berlin\./);
	});

	// The chart export accepts `time_zone` only for parity and never reads it.
	it('are offered on the responses export only, not on the chart export', () => {
		const { description } = new EmpirioAi();
		const inputs = (operation: string) =>
			publishedToolInputs(description, { resource: 'response', operation });
		expect(inputs('exportResponses')).toContain('timeZone');
		expect(inputs('exportCharts')).not.toContain('timeZone');
	});
});

describe('questionEntryToApi for the three types', () => {
	it('sends the file settings of a File Upload question', async () => {
		const question = await build({
			type: 'file-upload',
			question: 'Please attach your CV',
			required: true,
			fileTypes: ['image', 'pdf'],
			maxFiles: 3,
			// A booking field left on the entry is not this type's and is dropped.
			capacity: 4,
		});
		expect(question).toEqual({
			type: 'file-upload',
			question: 'Please attach your CV',
			required: true,
			file_types: ['pdf', 'image'],
			max_files: 3,
		});
	});

	it('sends the complete availability, capacity and notice of a booking', async () => {
		const question = await build({
			type: 'booking',
			question: 'When can we call you?',
			availability: {
				mode: 'datetime',
				interval: 15,
				weekdays: ['fri', 'mon'],
				hours: '09:00-12:00, 13:00 – 17:00',
				window: { type: 'fixed', from: '2026-11-02T00:00:00', to: '2026-11-30' },
				excluded: '2026-11-20, 2026-11-11, 2026-11-20',
				timeZone: 'Europe/Vienna',
			},
			capacity: 2,
			minNoticeHours: 48,
			allowMultiple: false,
		});
		expect(question).toEqual({
			type: 'booking',
			question: 'When can we call you?',
			availability: {
				mode: 'datetime',
				interval: 15,
				weekdays: ['mon', 'fri'],
				hours: [
					{ from: '09:00', to: '12:00' },
					{ from: '13:00', to: '17:00' },
				],
				window: { from: '2026-11-02', to: '2026-11-30' },
				excluded: ['2026-11-11', '2026-11-20'],
				time_zone: 'Europe/Vienna',
			},
			capacity: 2,
			min_notice_hours: 48,
		});
	});

	it('sends whole-day polls without slot length or hours, and a rolling window', async () => {
		const question = await build({
			type: 'scheduling-poll',
			question: 'Which days suit you?',
			availability: {
				mode: 'date',
				interval: 30,
				hours: '09:00-17:00',
				window: { type: 'rolling', days: 14 },
			},
			allowMultiple: false,
		});
		expect(question).toEqual({
			type: 'scheduling-poll',
			question: 'Which days suit you?',
			availability: { mode: 'date', window: { days: 14 } },
			allow_multiple: false,
		});
	});

	it('leaves out what the form does not carry, so the server defaults apply', async () => {
		expect(await build({ type: 'booking', question: 'Pick a slot' })).toEqual({
			type: 'booking',
			question: 'Pick a slot',
		});
	});

	it.each([
		[{ availability: { hours: '9-17' } }, 'not HH:MM-HH:MM'],
		[{ availability: { hours: '08:00-09:00, 10:00-11:00, 12:00-13:00, 14:00-15:00' } }, 'at most 3'],
		[{ availability: { window: { type: 'fixed', from: '2026-11-02' } } }, 'needs both'],
		[{ capacity: 51 }, 'between 1 and 50'],
		[{ availability: { weekdays: ['monday'] } }, 'unknown value "monday"'],
		[{ availability: { interval: 45 } }, 'Slot Length'],
		[{ availability: 'mon' }, '"Availability" has to be a collection'],
	])('refuses %j in the form’s own words', async (settings, message) => {
		await expect(build({ type: 'booking', question: 'Pick a slot', ...settings })).rejects.toThrow(
			message,
		);
	});
});

describe('question updates', () => {
	it('builds the replacing availability from the fields the author added', () => {
		expect(questionSettingsFrom({ availability: { weekdays: ['sat'] }, capacity: 3 }, fail)).toEqual({
			availability: { weekdays: ['sat'] },
			capacity: 3,
		});
	});

	it('offers every setting under Update Fields', () => {
		const builder = new EmpirioAi().description.properties.find((entry) => entry.name === 'questionOperations');
		const updateFields = (builder?.options as Array<{ values: Array<{ name: string; options?: Array<{ name: string }> }> }>)[0]
			.values.find((entry) => entry.name === 'updateFields');
		const names = (updateFields?.options ?? []).map((option) => option.name);
		expect(names).toEqual(
			expect.arrayContaining(['fileTypes', 'maxFiles', 'availability', 'capacity', 'minNoticeHours', 'allowMultiple']),
		);
	});
});

describe('response:exportFiles', () => {
	const properties = new EmpirioAi().description.properties;
	const context = (parameters: Record<string, unknown>) => ({
		getNodeParameter: (name: string, fallback?: unknown) => (name in parameters ? parameters[name] : fallback),
		getNode: () => ({ name: 'empirio.ai' }),
	});

	it('reads the file export route', () => {
		expect(findOperation(properties, 'response', 'exportFiles').action).toBe('Export uploaded files');
		const request = resolveRequest(properties, 'response', 'exportFiles', { surveyId: 'srv_1' });
		expect(request.method).toBe('GET');
		expect(request.url).toBe('/surveys/srv_1/responses/export/files');
	});

	const RESPONSE_ID = 'resp_wjTx0wZNwvjATA2vqQHpuA';
	const FILE_ID = 'file_Q2xhcmlmeWluZ0lkMDAwMA';

	it('sends the two public IDs for one file, and only the question for a ZIP', async () => {
		const one = await setExportFilesQuery.call(
			context({ filesToExport: 'file', responseId: RESPONSE_ID, fileId: FILE_ID, questionId: 'q_cv' }) as never,
			{} as never,
		);
		expect(one.qs).toEqual({ response_id: RESPONSE_ID, file_id: FILE_ID });

		const zip = await setExportFilesQuery.call(
			context({ filesToExport: 'zip', responseId: 'resp_abc', fileId: 'file_xyz', questionId: 'q_cv' }) as never,
			{} as never,
		);
		expect(zip.qs).toEqual({ question_id: 'q_cv' });

		const all = await setExportFilesQuery.call(context({ filesToExport: 'zip', questionId: '' }) as never, {} as never);
		expect(all.qs).toEqual({});
	});

	it.each([`${RESPONSE_ID} `, 'resp_abc', '17', 'file_Q2xhcmlmeWluZ0lkMDAwMA', 42])(
		'refuses the Response ID %j before sending anything',
		async (responseId) => {
			await expect(
				setExportFilesQuery.call(context({ filesToExport: 'file', responseId, fileId: FILE_ID }) as never, {} as never),
			).rejects.toThrow('Response ID');
		},
	);

	it.each(['file_xyz', RESPONSE_ID, `${FILE_ID}x`, ''])('refuses the File ID %j before sending anything', async (fileId) => {
		await expect(
			setExportFilesQuery.call(context({ filesToExport: 'file', responseId: RESPONSE_ID, fileId }) as never, {} as never),
		).rejects.toThrow('File ID');
	});

	it('accepts a part_ ID of an incomplete participation', async () => {
		const part = await setExportFilesQuery.call(
			context({ filesToExport: 'file', responseId: 'part_jSh1yYC83FWbZ5by4cz4bg', fileId: FILE_ID }) as never,
			{} as never,
		);
		expect(part.qs).toEqual({ response_id: 'part_jSh1yYC83FWbZ5by4cz4bg', file_id: FILE_ID });
	});

	it('downloads one file behind its link without credentials and attaches it', async () => {
		const httpRequest = vi.fn().mockResolvedValue(Buffer.from('%PDF-1.7'));
		const prepareBinaryData = vi.fn().mockResolvedValue({ fileName: 'cv.pdf', mimeType: 'application/pdf', data: 'x' });
		const json = {
			kind: 'file',
			download_url: 'https://storage.example/signed/cv.pdf?token=t',
			expires_at: '2026-10-23T08:00:00.000Z',
			name: 'cv.pdf',
			content_type: 'application/pdf',
			size_bytes: 8,
		};
		const [item] = await attachDownloadedFile.call(
			{ ...context({ filesToExport: 'file', binaryPropertyName: 'document' }), helpers: { httpRequest, prepareBinaryData } } as never,
			[{ json }],
		);
		expect(httpRequest).toHaveBeenCalledWith({
			method: 'GET',
			url: json.download_url,
			encoding: 'arraybuffer',
			json: false,
		});
		expect(prepareBinaryData).toHaveBeenCalledWith(Buffer.from('%PDF-1.7'), 'cv.pdf', 'application/pdf');
		expect(item.json).toEqual(json);
		expect(item.binary?.document).toEqual({ fileName: 'cv.pdf', mimeType: 'application/pdf', data: 'x' });
	});

	it('returns the ZIP part links as they are', async () => {
		const httpRequest = vi.fn();
		const json = {
			kind: 'zip',
			parts: [{ index: 1, download_url: 'https://storage.example/signed/files.zip?token=t', expires_at: '2026-10-23T08:00:00.000Z', size_bytes: 9, file_count: 1 }],
			file_count: 1,
			skipped_file_count: 0,
		};
		const items = await attachDownloadedFile.call(
			{ ...context({ filesToExport: 'zip' }), helpers: { httpRequest } } as never,
			[{ json }],
		);
		expect(items).toEqual([{ json }]);
		expect(httpRequest).not.toHaveBeenCalled();
	});
});

describe('Flat Answers with files and slots', () => {
	it('keeps the structured file and slot answers under the question titles', () => {
		const files = [
			{ file_id: 'file_a', name: 'cv.pdf', size_bytes: 8, content_type: 'application/pdf' },
		];
		const slots = [{ start: '2026-11-02T09:00:00+01:00', end: '2026-11-02T09:30:00+01:00', timezone: 'Europe/Berlin' }];
		expect(
			buildFlatAnswers(
				{ q_file: files, q_slot: slots },
				[
					{ question_id: 'q_file', question_title: 'Your CV' },
					{ question_id: 'q_slot', question_title: 'Call slot' },
				],
				false,
			),
		).toEqual({ 'Your CV': files, 'Call slot': slots });
	});
});
