/**
 * Locales supported by empirio.ai survey rendering and translation.
 *
 * This package is published from a standalone mirror, so it carries its own
 * copy of the values. The repository-level integration parity test compares
 * these values with the application's canonical SUPPORTED_LOCALES list.
 */
export const supportedLocaleOptions = [
	{ name: 'English (United States)', value: 'en-US' },
	{ name: 'English (United Kingdom)', value: 'en-GB' },
	{ name: 'German (Germany)', value: 'de-DE' },
	{ name: 'German (Austria)', value: 'de-AT' },
	{ name: 'German (Switzerland)', value: 'de-CH' },
	{ name: 'French', value: 'fr-FR' },
	{ name: 'Spanish', value: 'es-ES' },
	{ name: 'Italian', value: 'it-IT' },
	{ name: 'Dutch', value: 'nl-NL' },
] as const;

export const masterLocaleOptions = [
	{ name: 'Use Account Default', value: '' },
	...supportedLocaleOptions,
];
