import type { INodePropertyOptions } from 'n8n-workflow';

/**
 * The time zone dropdown, shared by the export option and the availability
 * of appointment booking and scheduling poll questions.
 *
 * Built once, from the runtime's own IANA list. That list omits `UTC`, the
 * export default, so it is put first. The API checks a zone by formatting a
 * date with it rather than against a list, and accepts zones this list does
 * not name (`Asia/Kolkata` beside the listed `Asia/Calcutta`, `Etc/GMT+5`), so
 * every field fed from here also takes an expression.
 *
 * Served by a load-options method rather than written into the fields: the
 * list has over 400 entries, and four fields carry it.
 */
const TIME_ZONE_OPTIONS: INodePropertyOptions[] = (() => {
	const { supportedValuesOf } = Intl as unknown as {
		supportedValuesOf?: (key: 'timeZone') => string[];
	};
	const zones = (supportedValuesOf?.('timeZone') ?? []).filter((zone) => zone !== 'UTC');
	return ['UTC', ...zones].map((zone) => ({ name: zone, value: zone }));
})();

export async function getTimeZones(): Promise<INodePropertyOptions[]> {
	return TIME_ZONE_OPTIONS;
}
