/**
 * The editor tabs of Survey → Create and Update as collections, in the web UI's
 * order: tab → card → field (AGENTS.md → The web UI is the master structure).
 *
 * Each section is one collection whose single preSend sends exactly the fields
 * the author added to it. A field states its route like any n8n field — a
 * canonical `<tab>.<card>.<key>` body property, or its own preSends, which read
 * the field at its full parameter path — and the section runs that route. The
 * options the editor shows carry no routing of their own, so n8n does not run
 * a route a second time.
 *
 * The options keep the web UI's order rather than n8n's alphabetical one: n8n
 * lists a collection's options as declared.
 */
import {
	NodeOperationError,
	type IDataObject,
	type IDisplayOptions,
	type IExecuteSingleFunctions,
	type IHttpRequestOptions,
	type INodeProperties,
	type PreSendAction,
} from 'n8n-workflow';
import { assign, setCreateLogoIntoBody, setLogoUrlIntoBody } from './SurveyBody';
import { displayModeDescription, displayModeOptions, templateOptions } from './SurveyFieldOptions';
import { surveySharingFields } from './SurveySharing';

export type TabVariant = 'create' | 'update';
type Value = string | boolean;

/**
 * Show a field only for some values of a sibling control, as the web UI's
 * `visibleWhen` and `appliesTo.modes` do. On Create the sibling has to be set to
 * one of them. On Update an unset sibling keeps a stored value the node cannot
 * see, so the field hides only for the other values.
 */
export function when(
	variant: TabVariant,
	sibling: string,
	values: Value[],
	all: Value[],
): IDisplayOptions {
	if (variant === 'create') return { show: { [sibling]: values } };
	return { hide: { [sibling]: all.filter((value) => !values.includes(value)) } };
}

/**
 * The rule of {@link when}, applied to the value the sibling evaluated to. n8n
 * shows every dependent field while its parent holds an expression (a
 * `$fromAI` included), so a builder checks the evaluated parent before it reads
 * a dependent field.
 */
export function shownFor(variant: TabVariant, parent: unknown, values: Value[], all: Value[]): boolean {
	if (variant === 'create') return values.includes(parent as Value);
	return !all.some((value) => !values.includes(value) && value === parent);
}

/**
 * Send the fields added to one section. A string the author added but left
 * blank says nothing and is skipped; `false`, `null` and `[]` are answers and
 * are sent.
 */
function sectionAction(path: string, fields: INodeProperties[]): PreSendAction {
	return async function (this: IExecuteSingleFunctions, request: IHttpRequestOptions) {
		const collected = (this.getNodeParameter(path, {}) ?? {}) as IDataObject;
		for (const field of fields) {
			if (!Object.prototype.hasOwnProperty.call(collected, field.name)) continue;
			const value = collected[field.name];
			if (value === undefined || (typeof value === 'string' && !value.trim())) continue;
			const send = field.routing?.send;
			if (send?.preSend) {
				for (const action of send.preSend) request = await action.call(this, request);
			} else if (typeof send?.property === 'string') {
				const body = { ...((request.body as IDataObject) ?? {}) };
				assign(body, send.property, typeof value === 'string' ? value.trim() : value);
				request.body = body;
			}
		}
		return request;
	};
}

/**
 * One tab, or one card inside a tab, as a collection at `path` (its full
 * parameter path; the last segment is its name). The fields stay in the order
 * given, which is the web UI's.
 */
export function tabSection(
	path: string,
	displayName: string,
	fields: INodeProperties[],
	description: string,
): INodeProperties {
	return {
		displayName,
		name: path.split('.').pop() as string,
		type: 'collection',
		default: {},
		placeholder: 'Add Field',
		description,
		routing: { send: { preSend: [sectionAction(path, fields)] } },
		options: fields.map((field) => {
			const copy = { ...field };
			delete copy.routing;
			return copy;
		}),
	};
}

/** The parameter that holds a variant's tabs. */
export function tabsParent(variant: TabVariant): string {
	return variant === 'create' ? 'additionalFields' : 'updateFields';
}

/**
 * Build → Appearance, in its cards' order: Branding (header image, logo,
 * empirio.ai branding, primary color), Design templates, Display mode and
 * Additional options. A card with one control is that control.
 */
export function appearanceTab(variant: TabVariant): INodeProperties {
	const path = `${tabsParent(variant)}.appearance`;
	const create = variant === 'create';
	const branding: INodeProperties[] = [
		{
			displayName: create ? 'Header Image URL' : 'Header Image URL or Path',
			name: 'headerImageUrl',
			type: 'string',
			default: '',
			placeholder: 'e.g. https://example.com/header.png',
			description: create
				? 'The header image, as an HTTPS URL to import (PNG, JPEG or WebP, at least 1200 × 300 pixels, at most 6,000 pixels per side and 16 megapixels, up to 5 MiB).'
				: 'The header image: an HTTPS URL to import (PNG, JPEG or WebP, at least 1200 × 300 pixels, at most 6,000 pixels per side and 16 megapixels, up to 5 MiB) or the stored path Survey → Get returns. Leave blank to keep it; the literal `null` removes the image and its position.',
			routing: { send: { preSend: [headerImageAction(`${path}.branding`, false, variant)] } },
		},
		{
			// On Create a position needs the image it places, on Update it can move a stored one.
			// No display rule for a filled field reads alike on every n8n version, so the
			// description names the condition and the builder refuses a position alone.
			displayName: 'Header Image Position',
			name: 'headerImagePosition',
			type: 'fixedCollection',
			default: {},
			placeholder: 'Set Position',
			typeOptions: { multipleValues: false },
			options: [
				{
					name: 'position',
					displayName: 'Position',
					values: [
						{ displayName: 'Horizontal', name: 'x', type: 'number', default: 0.5, typeOptions: { minValue: 0, maxValue: 1, numberPrecision: 2 } },
						{ displayName: 'Vertical', name: 'y', type: 'number', default: 0.5, typeOptions: { minValue: 0, maxValue: 1, numberPrecision: 2 } },
					],
				},
			],
			description: create
				? 'Position metadata, 0 to 1 on each axis, together with Header Image URL. The banner is always centered; this value does not change its visible crop.'
				: 'Position metadata, 0 to 1 on each axis. The banner is always centered; this value does not change its visible crop.',
			routing: { send: { preSend: [headerImageAction(`${path}.branding`, true, variant)] } },
		},
		create
			? {
					displayName: 'Logo URL',
					name: 'logoUrl',
					type: 'string',
					default: '',
					placeholder: 'e.g. https://cdn.example.com/logo.png',
					routing: { send: { preSend: [setCreateLogoIntoBody] } },
					description:
						'The survey logo, as an `https` URL. Supports PNG, JPEG or WebP (at most 5 MiB, 6,000 pixels per side and 16 megapixels) or static SVG without external resources (at most 5 MiB, vector data preserved). A storage path is not accepted here — it would have to contain the ID of a survey that does not exist yet; Survey → Update takes both forms.',
				}
			: {
					displayName: 'Logo URL or Path',
					name: 'logoUrl',
					type: 'string',
					default: '',
					placeholder: 'e.g. https://example.com/logo.png',
					routing: { send: { preSend: [setLogoUrlIntoBody] } },
					description:
						'An HTTPS image URL to import (PNG, JPEG or WebP (at most 5 MiB, 6,000 pixels per side and 16 megapixels) or static SVG without external resources (at most 5 MiB, vector data preserved)), or the storage asset path Survey → Get returns under Appearance. Leave empty to keep the logo; send the literal `null` or an expression returning null to remove it.',
				},
		{
			displayName: 'Remove empirio.ai Branding',
			name: 'hideBranding',
			type: 'boolean',
			default: false,
			routing: { send: { type: 'body', property: 'appearance.branding.hide_branding' } },
			description: 'Whether to hide the empirio.ai branding in the survey footer',
		},
		{
			displayName: 'Primary Color',
			name: 'primaryColor',
			type: 'color',
			default: '',
			routing: { send: { type: 'body', property: 'appearance.branding.primary_color' } },
			description: 'Accent color used throughout the survey',
		},
	];
	const additionalOptions: INodeProperties[] = [
		{
			displayName: 'Progress Bar',
			name: 'showProgress',
			type: 'boolean',
			default: true,
			routing: { send: { type: 'body', property: 'appearance.additional_options.show_progress' } },
			description: 'Whether respondents see a progress bar',
		},
		{
			displayName: 'Question Numbers',
			name: 'showQuestionNumbers',
			type: 'boolean',
			default: true,
			routing: { send: { type: 'body', property: 'appearance.additional_options.show_question_numbers' } },
			description: 'Whether questions are numbered for respondents',
		},
	];
	return tabSection(
		path,
		'Appearance',
		[
			tabSection(
				`${path}.branding`,
				'Branding',
				branding,
				'Header image, logo, empirio.ai branding and primary color. Only added fields are sent.',
			),
			{
				displayName: 'Design Template',
				name: 'template',
				type: 'options',
				options: templateOptions,
				default: 'standard',
				routing: { send: { type: 'body', property: 'appearance.template' } },
				description: 'Visual template applied to the survey',
			},
			{
				displayName: 'Display Mode',
				name: 'displayMode',
				type: 'options',
				options: displayModeOptions,
				default: 'single',
				routing: { send: { type: 'body', property: 'appearance.display_mode' } },
				description: displayModeDescription,
			},
			tabSection(
				`${path}.additionalOptions`,
				'Additional Options',
				additionalOptions,
				'Progress bar and question numbers. Only added fields are sent.',
			),
		],
		'Build → Appearance: Branding, Design Template, Display Mode and Additional Options. Only added fields are sent.',
	);
}

/** The header image URL as the author gave it: blank says nothing, `null` removes it. */
function headerImageUrl(raw: unknown): string | null | undefined {
	const text = raw === null ? 'null' : typeof raw === 'string' ? raw.trim() : '';
	if (!text) return undefined;
	return text === 'null' ? null : text;
}

function headerImageAction(path: string, position: boolean, variant: TabVariant): PreSendAction {
	return async function (this: IExecuteSingleFunctions, request: IHttpRequestOptions) {
		const fail = (message: string, description?: string): never => {
			throw new NodeOperationError(this.getNode(), 'Invalid header image', { message, description });
		};
		let value: unknown;
		if (position) {
			const raw = this.getNodeParameter(`${path}.headerImagePosition`, {});
			const point = (raw as IDataObject)?.position as IDataObject | undefined;
			if (!point) return request;
			if (![point.x, point.y].every((n) => typeof n === 'number' && Number.isFinite(n) && n >= 0 && n <= 1)) {
				fail('"Header Image Position" needs Horizontal and Vertical from 0 to 1');
			}
			if (
				variant === 'create' &&
				typeof headerImageUrl(this.getNodeParameter(`${path}.headerImageUrl`, '')) !== 'string'
			) {
				fail(
					'"Header Image Position" needs "Header Image URL"',
					'A new survey has no header image to place. Add Header Image URL, or leave the position out.',
				);
			}
			value = { x: point.x, y: point.y };
		} else {
			value = headerImageUrl(this.getNodeParameter(`${path}.headerImageUrl`, ''));
			if (value === undefined) return request;
		}
		const body = { ...((request.body as IDataObject) ?? {}) };
		assign(body, `appearance.branding.${position ? 'header_image_position' : 'header_image_url'}`, value);
		request.body = body;
		return request;
	};
}

/**
 * Survey → Update → Share, in the Share tab's order: the Share Links card
 * (participant, presentation and results links), then Access.
 */
export const shareTab = tabSection(
	'updateFields.share',
	'Share',
	surveySharingFields,
	'Share tab: the Share Links card (participant access code, presentation and results links), which applies immediately, and the access control, which takes effect with the next publish. Only added fields are sent.',
);
/** AI mode applies only the prompt's draft changes, so the draft's access control is a manual-mode field. */
export const aiShareTab = tabSection(
	'updateFields.share',
	'Share',
	surveySharingFields.filter((field) => field.name !== 'accessMode'),
	'Share tab: the Share Links card (participant access code, presentation and results links), which applies immediately. Only added fields are sent.',
);
