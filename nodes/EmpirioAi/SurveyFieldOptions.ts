import type { INodeProperties } from 'n8n-workflow';

/** The design templates with the web UI's names, in its order. */
export const templateOptions = [
	['standard', 'Standard - Light', 'Clean and professional'],
	['modern', 'Standard - Dark', 'Standard layout with dark background'],
	['forest', 'Forest', 'Elegant dark green with Poppins font'],
	['amber', 'Amber', 'Elegant dark blue with Poppins font'],
	['cosmos', 'Cosmos', 'Animated geometric background'],
	['aurora', 'Aurora', 'Light with animated elements'],
	['nebula', 'Nebula', 'Violet with geometric effects'],
	['eclipse', 'Eclipse', 'Dark with white lines and purple accents'],
].map(([value, name, description]) => ({ name, value, description }));

/** Appearance → Display mode, with the web UI's names. */
export const displayModeOptions = [
	{ name: 'All Questions on One Page', value: 'all' },
	{ name: 'One Question Per Page', value: 'single' },
	{ name: 'Flexible Page Layout', value: 'pages', description: 'Group questions into pages' },
];

export const displayModeDescription =
	'How questions are laid out for respondents. Flexible Page Layout keeps existing or AI-generated pages; without pages, each question starts on its own page. Arrange pages in the web editor or through the API.';

/** Welcome or End Page → Title Alignment, sent as `title_alignment`. */
export function titleAlignmentField(page: string): INodeProperties {
	return {
		displayName: 'Title Alignment',
		name: 'titleAlignment',
		type: 'options',
		default: 'center',
		options: [
			{ name: 'Left', value: 'left' },
			{ name: 'Center', value: 'center' },
			{ name: 'Right', value: 'right' },
			{ name: 'Justify', value: 'justify' },
		],
		description: `Alignment of the ${page} title. Without it the title is centered.`,
	};
}
