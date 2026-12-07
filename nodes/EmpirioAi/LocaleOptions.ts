/**
 * Locales supported by empirio.ai survey rendering and translation.
 *
 * This package is published from a standalone mirror, so it carries its own
 * copy of the values. The repository-level integration parity test compares
 * these values with the application's canonical APP_LOCALES list.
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
] as const;

export const masterLocaleOptions = [
	{ name: 'Automatic', value: '' },
	...supportedLocaleOptions,
];
