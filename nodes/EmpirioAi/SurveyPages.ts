/**
 * Build → Overview's Welcome page and End page cards on Survey → Create and
 * Update. The end page holds the card's content first, then its Settings
 * dialog (`end_page.settings`) in the dialog's order: Headline, Description,
 * Button and Redirect, and what the chosen button or redirect needs.
 */
import {
	NodeOperationError,
	type IDataObject,
	type IExecuteSingleFunctions,
	type IHttpRequestOptions,
	type INodeProperties,
	type PreSendAction,
} from 'n8n-workflow';

import { describeValue } from '../shared/parameters';
import { checkOutgoingTarget, mergeSettings } from './ModeSettingsBody';
import { setSectionIntoBody } from './SurveyBody';
import { titleAlignmentField } from './SurveyFieldOptions';
import { shownFor, tabsParent, when, type TabVariant } from './SurveyTabs';

const ACTIONS = ['default', 'none', 'own', 'redirect'];

/**
 * `welcome_page.enabled` is not optional on `survey_create`, and
 * `end_page.enabled` is required beside the card's content, so a new page that
 * sets anything else is enabled: an author who writes a page on a new survey
 * means it to be shown. A generated end page is the exception (see
 * `setEndPageIntoBody`).
 */
const createRequired = (variant: TabVariant): IDataObject =>
	variant === 'create' ? { enabled: true } : {};

export function welcomePageSection(variant: TabVariant): INodeProperties {
	return {
		displayName: 'Welcome Page',
		name: 'welcomePage',
		type: 'collection',
		placeholder: 'Add Field',
		default: {},
		routing: {
			send: {
				preSend: [
					setSectionIntoBody(
						`${tabsParent(variant)}.welcomePage`,
						'welcome_page',
						{
							enabled: 'enabled',
							title: 'title',
							titleAlignment: 'title_alignment',
							description: 'description',
						},
						createRequired(variant),
					),
				],
			},
		},
		description: 'Welcome page shown before the first question. Only what you add here is changed.',
		options: [
			{
				displayName: 'Welcome Page',
				name: 'enabled',
				type: 'boolean',
				default: true,
				description: 'Whether respondents see a welcome page before the first question',
			},
			{
				displayName: 'Title',
				name: 'title',
				type: 'string',
				default: '',
				description: 'Welcome page title',
			},
			titleAlignmentField('welcome page'),
			{
				displayName: 'Description',
				name: 'description',
				type: 'string',
				typeOptions: { rows: 3 },
				default: '',
				description:
					'Text under the title — for example how long the survey takes. An `&lt;img&gt;` whose `src` is an `https` URL is imported like an option image (PNG, JPEG or WebP, at most 5 MiB, 6,000 pixels per side and 16 megapixels); a storage path a survey read reports is kept.',
			},
		],
	};
}

/** The end page card's own content, in the API's names. */
const END_PAGE_CONTENT: Record<string, string> = {
	enabled: 'enabled',
	title: 'title',
	titleAlignment: 'title_alignment',
	description: 'description',
};

type Fail = (message: string, description?: string) => never;

function text(value: unknown): string | undefined {
	return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined;
}

function seconds(value: unknown, fail: Fail): number {
	const number = typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
	if (typeof number !== 'number' || !Number.isInteger(number) || number < 0 || number > 30) {
		fail(`"Redirect After (Seconds)" has to be a whole number from 0 to 30, not ${describeValue(value)}`);
	}
	return number as number;
}

/**
 * Put the end page on the body. The card's content goes to `end_page`, the
 * Settings dialog's switches to `end_page.settings`, and Button and Redirect
 * the way every automation package sends it:
 *
 * - empirio.ai Button: `settings.url_params.outgoing.action` `none`, with both
 *   button flags off, which also brings the button back from No Button;
 * - No Button: `hide_default_button` on and `show_custom_button` off;
 * - Your Own Button: the action `own_button`, the address
 *   (`custom_button_url`, one stored field with `outgoing.url`) as
 *   `outgoing.url` and the text as `end_page.settings.custom_button_text`;
 * - Redirect: the action `redirect`, the address as `outgoing.url` and the
 *   countdown as `outgoing.delay_seconds`.
 *
 * The action, address and delay are the values Settings → URL Parameters
 * writes; two different answers are refused. On an AI create the title,
 * alignment and description the author filled in replace the generated end
 * page; `enabled`, the dialog and the target join it, so only that content
 * switches the page on there, where anything added switches a manual one on.
 * Your own button switches it on in either mode (`checkOutgoingTarget`).
 */
function setEndPageIntoBody(path: string, variant: TabVariant): PreSendAction {
	return async function (
		this: IExecuteSingleFunctions,
		requestOptions: IHttpRequestOptions,
	): Promise<IHttpRequestOptions> {
		const fail: Fail = (message, description) => {
			throw new NodeOperationError(this.getNode(), 'Invalid end page', { message, description });
		};
		const collected = (this.getNodeParameter(path, {}) ?? {}) as IDataObject;
		const dialog = (
			collected.settings !== null && typeof collected.settings === 'object' ? collected.settings : {}
		) as IDataObject;
		const action = dialog.buttonAction;
		if (action !== undefined && !ACTIONS.includes(String(action))) {
			fail(
				`"Button and Redirect" has to be "empirio.ai Button", "No Button", "Your Own Button" or "Redirect", not ${describeValue(action)}`,
			);
		}

		const content: IDataObject = {};
		for (const [parameter, apiKey] of Object.entries(END_PAGE_CONTENT)) {
			const value = collected[parameter];
			if (value === undefined || (typeof value === 'string' && value.trim().length === 0)) continue;
			content[apiKey] = typeof value === 'string' ? value.trim() : value;
		}

		const settings: IDataObject = {};
		for (const [parameter, apiKey] of [
			['showTitle', 'show_title'],
			['showDescription', 'show_description'],
		]) {
			const value = dialog[parameter];
			if (value !== undefined && !(typeof value === 'string' && value.trim().length === 0)) settings[apiKey] = value;
		}
		const outgoing: IDataObject = {};
		if (action === 'default') {
			outgoing.action = 'none';
			Object.assign(settings, { show_custom_button: false, hide_default_button: false });
		} else if (action === 'none') {
			Object.assign(settings, { show_custom_button: false, hide_default_button: true });
		} else if (action === 'own') {
			outgoing.action = 'own_button';
		} else if (action === 'redirect') {
			outgoing.action = 'redirect';
		}
		// A field the chosen button or redirect hides is not read, also when the
		// choice is an expression and n8n shows every field.
		const shown = (values: string[]) => shownFor(variant, action, values, ACTIONS);
		if (shown(['own', 'redirect']) && text(dialog.customButtonUrl)) outgoing.url = text(dialog.customButtonUrl);
		if (shown(['own']) && text(dialog.customButtonText)) settings.custom_button_text = text(dialog.customButtonText);
		if (shown(['redirect']) && dialog.redirectDelaySeconds !== undefined && dialog.redirectDelaySeconds !== '') {
			outgoing.delay_seconds = seconds(dialog.redirectDelaySeconds, fail);
		}

		const filled = [content, settings, outgoing].some((part) => Object.keys(part).length > 0);
		if (!filled) return requestOptions;

		const page: IDataObject = { ...content };
		const joinsGenerated =
			variant === 'create' &&
			this.getNodeParameter('mode', 'manual') === 'ai' &&
			!Object.keys(content).some((key) => key !== 'enabled');
		if (page.enabled === undefined && !joinsGenerated) Object.assign(page, createRequired(variant));

		const body = (requestOptions.body as IDataObject) ?? {};
		const next: IDataObject = { ...body };
		if (Object.keys(page).length > 0 || Object.keys(settings).length > 0) {
			const stored = (body.end_page as IDataObject) ?? {};
			next.end_page = {
				...stored,
				...page,
				...(Object.keys(settings).length > 0
					? { settings: { ...((stored.settings as IDataObject) ?? {}), ...settings } }
					: {}),
			};
		}
		if (Object.keys(outgoing).length > 0) {
			next.settings = mergeSettings(body.settings as IDataObject | undefined, { url_params: { outgoing } }, fail, 'endPage');
		}
		checkOutgoingTarget(next, fail, variant === 'create');
		requestOptions.body = next;
		return requestOptions;
	};
}

export function endPageSection(variant: TabVariant): INodeProperties {
	// The end page card's Settings dialog, in its order.
	const dialog: INodeProperties[] = [
		{
			displayName: 'Headline',
			name: 'showTitle',
			type: 'boolean',
			default: true,
			description: 'Whether the end page shows its title. Turn off to hide it even when one is set.',
		},
		{
			displayName: 'Description',
			name: 'showDescription',
			type: 'boolean',
			default: true,
			description: 'Whether the end page shows its text. Turn off to hide it even when one is set.',
		},
		{
			displayName: 'Button and Redirect',
			name: 'buttonAction',
			type: 'options',
			default: 'default',
			options: [
				{
					name: 'empirio.ai Button',
					value: 'default',
					description: 'The standard button that leads to empirio.ai',
				},
				{ name: 'No Button', value: 'none', description: 'The end page shows no button' },
				{
					name: 'Your Own Button',
					value: 'own',
					description: 'A button with your own text that opens the target address',
				},
				{
					name: 'Redirect',
					value: 'redirect',
					description:
						'Sends participants to the target address automatically after a delay. Not for live polls.',
				},
			],
			description:
				'What the end page offers after submitting. The same setting as Settings → URL Parameters → Outgoing → Target Address After Submitting: fill in one of them, or the same choice in both.',
		},
		{
			displayName: 'Target Address',
			name: 'customButtonUrl',
			type: 'string',
			default: '',
			placeholder: 'https://example.com',
			displayOptions: when(variant, 'buttonAction', ['own', 'redirect'], ACTIONS),
			description:
				'Where the button or the redirect leads. The same address as Settings → URL Parameters → Outgoing → Target Address.',
		},
		{
			displayName: 'Button Text',
			name: 'customButtonText',
			type: 'string',
			default: '',
			placeholder: 'Open website',
			displayOptions: when(variant, 'buttonAction', ['own'], ACTIONS),
			description: 'Label of your own button',
		},
		{
			displayName: 'Redirect After (Seconds)',
			name: 'redirectDelaySeconds',
			type: 'number',
			default: 3,
			typeOptions: { minValue: 0, maxValue: 30, numberPrecision: 0 },
			displayOptions: when(variant, 'buttonAction', ['redirect'], ACTIONS),
			description:
				'Seconds this page counts down before the redirect, 0 to 30. Surveys and quizzes only. The same value as Settings → URL Parameters → Outgoing → Redirect After (Seconds).',
		},
	];
	// The card's content, then its Settings dialog, as in the web UI.
	const options: INodeProperties[] = [
		{
			displayName: 'End Page',
			name: 'enabled',
			type: 'boolean',
			default: true,
			description: 'Whether respondents see an end page after the final question',
		},
		{
			displayName: 'Title',
			name: 'title',
			type: 'string',
			default: '',
			description: 'End page title. Leave out to keep the default thank-you title.',
		},
		titleAlignmentField('end page'),
		{
			displayName: 'Description',
			name: 'description',
			type: 'string',
			typeOptions: { rows: 3 },
			default: '',
			description:
				'End page text. Leave out to keep the default wording. An `&lt;img&gt;` whose `src` is an `https` URL is imported like an option image (PNG, JPEG or WebP, at most 5 MiB, 6,000 pixels per side and 16 megapixels); a storage path a survey read reports is kept.',
		},
		{
			displayName: 'Settings',
			name: 'settings',
			type: 'collection',
			placeholder: 'Add Setting',
			default: {},
			description:
				variant === 'create'
					? "The end page's Settings dialog: Headline, Description and Button and Redirect. In AI mode these join the generated end page; Title, Title Alignment and Description replace it."
					: "The end page's Settings dialog: Headline, Description and Button and Redirect. Only added fields are sent.",
			options: dialog,
		},
	];
	return {
		displayName: 'End Page',
		name: 'endPage',
		type: 'collection',
		placeholder: 'Add Field',
		default: {},
		routing: { send: { preSend: [setEndPageIntoBody(`${tabsParent(variant)}.endPage`, variant)] } },
		description:
			'End page shown after the final question: its content, then its Settings dialog. Only what you add here is changed.',
		options,
	};
}
