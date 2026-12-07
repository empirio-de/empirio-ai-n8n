import {
	NodeHelpers,
	type IDataObject,
	type IHttpRequestOptions,
	type INodeProperties,
} from 'n8n-workflow';
import { describe, expect, it } from 'vitest';
import { EmpirioAi } from '../nodes/EmpirioAi/EmpirioAi.node';
import { requireTitleInManualMode } from '../nodes/EmpirioAi/SurveyBody';
import { buildQuestionsIntoBody } from '../nodes/EmpirioAi/QuestionTransformer';
import { createMockContext } from './helpers';

const description = new EmpirioAi().description;
function container(variant: 'create' | 'update', mode = 'manual') {
	return description.properties.find(
		(field) =>
			field.name === (variant === 'create' ? 'additionalFields' : 'updateFields') &&
			(!field.displayOptions?.show?.mode ||
				(field.displayOptions.show.mode as string[]).includes(mode)),
	)!;
}
function group(variant: 'create' | 'update', name: string, mode = 'manual') {
	return (container(variant, mode).options as INodeProperties[]).find(
		(field) => field.name === name,
	)!;
}
async function run(
	variant: 'create' | 'update',
	name: string,
	values: IDataObject | string,
	body: IDataObject = {},
	mode = 'manual',
) {
	const parent = variant === 'create' ? 'additionalFields' : 'updateFields';
	// A string control represents a null through an expression or the literal
	// removal sentinel. Resolve the expression after n8n applies saved defaults.
	const nullExpression = (value: unknown): unknown =>
		value === null
			? '={{ null }}'
			: Array.isArray(value)
				? value.map(nullExpression)
				: typeof value === 'object'
					? Object.fromEntries(
							Object.entries(value as IDataObject).map(([key, entry]) => [
								key,
								nullExpression(entry),
							]),
						)
					: value;
	const resolveNull = (value: unknown): unknown =>
		value === '={{ null }}'
			? null
			: Array.isArray(value)
				? value.map(resolveNull)
				: value !== null && typeof value === 'object'
					? Object.fromEntries(
							Object.entries(value as IDataObject).map(([key, entry]) => [key, resolveNull(entry)]),
						)
					: value;
	const stored = {
		resource: 'survey',
		operation: variant,
		mode,
		questionInput: 'json',
		[parent]: { [name]: nullExpression(values) },
	};
	const parameters = NodeHelpers.getNodeParameters(
		description.properties,
		stored,
		true,
		false,
		{ typeVersion: 1 },
		description,
	)!;
	const { context } = createMockContext({ parameters: resolveNull(parameters) as IDataObject });
	let request: IHttpRequestOptions = { url: '', body };
	for (const action of group(variant, name, mode).routing!.send!.preSend!)
		request = await action.call(context, request);
	return request.body as IDataObject;
}

const fieldsOf = (field: INodeProperties) => field.options as INodeProperties[];
const sub = (field: INodeProperties, name: string) => fieldsOf(field).find((candidate) => candidate.name === name)!;

describe('canonical editor-tab controls with real n8n defaults', () => {
	it.each(['create', 'update'] as const)(
		'offers every layout and emits it intact on %s',
		async (variant) => {
			const layout = sub(group(variant, 'appearance'), 'displayMode');
			expect(
				layout.options!.map((option) => ('value' in option ? option.value : undefined)),
			).toEqual(['all', 'single', 'pages']);
			for (const displayMode of ['all', 'single', 'pages'])
				expect(await run(variant, 'appearance', { displayMode })).toEqual({
					appearance: { display_mode: displayMode },
				});
			// The web UI's names.
			expect(layout.options!.map((option) => option.name)).toEqual([
				'All Questions on One Page',
				'One Question Per Page',
				'Flexible Page Layout',
			]);
			expect(layout.description).toMatch(/without pages/i);
		},
	);
	it('describes the Update logo import and stored-path support under Appearance → Branding', () => {
		const logo = sub(sub(group('update', 'appearance'), 'branding'), 'logoUrl');
		expect(logo.displayName).toBe('Logo URL or Path');
		expect(logo.description).toMatch(/HTTPS/);
		expect(logo.description).toMatch(/Appearance/);
		expect(logo.description).not.toMatch(/no counterpart|not an absolute URL/);
	});
	it.each(['create', 'update'] as const)(
		'offers the editor tabs and their cards in the web UI order on %s',
		(variant) => {
			const options = container(variant).options as INodeProperties[];
			// Build (welcome page, questions, end page, appearance), Logic, Settings,
			// the Language card's translations, Share.
			expect(options.map((field) => field.name)).toEqual(
				variant === 'create'
					? ['welcomePage', 'endPage', 'appearance', 'logicRules', 'settings', 'translations', 'share']
					: [
							'welcomePage',
							'questionOperations',
							'optionOperations',
							'endPage',
							'appearance',
							'logicRuleOperations',
							'settings',
							'translations',
							'share',
						],
			);
			expect(options.some((field) => field.type === 'hidden')).toBe(false);
			const appearance = group(variant, 'appearance');
			expect(fieldsOf(appearance).map((field) => field.name)).toEqual([
				'branding',
				'template',
				'displayMode',
				'additionalOptions',
			]);
			expect(fieldsOf(appearance).map((field) => field.displayName)).toEqual([
				'Branding',
				'Design Template',
				'Display Mode',
				'Additional Options',
			]);
			expect(fieldsOf(sub(appearance, 'branding')).map((field) => field.name)).toEqual([
				'headerImageUrl',
				'headerImagePosition',
				'logoUrl',
				'hideBranding',
				'primaryColor',
			]);
			expect(fieldsOf(sub(appearance, 'additionalOptions')).map((field) => field.displayName)).toEqual([
				'Progress Bar',
				'Question Numbers',
			]);
			expect(
				(sub(appearance, 'template').options as Array<{ value: string }>).map((option) => option.value),
			).toEqual(['standard', 'modern', 'forest', 'amber', 'cosmos', 'aurora', 'nebula', 'eclipse']);
			expect(fieldsOf(group(variant, 'welcomePage')).map((field) => field.name)).toEqual([
				'enabled',
				'title',
				'titleAlignment',
				'description',
			]);
			// The end page card's content, then its Settings dialog.
			expect(fieldsOf(group(variant, 'endPage')).map((field) => field.displayName)).toEqual([
				'End Page',
				'Title',
				'Title Alignment',
				'Description',
				'Settings',
			]);
			const dialog = sub(group(variant, 'endPage'), 'settings');
			expect(fieldsOf(dialog).map((field) => field.displayName)).toEqual([
				'Headline',
				'Description',
				'Button and Redirect',
				'Target Address',
				'Button Text',
				'Redirect After (Seconds)',
			]);
			expect(sub(dialog, 'redirectDelaySeconds')).toMatchObject({
				type: 'number',
				typeOptions: { minValue: 0, maxValue: 30, numberPrecision: 0 },
			});
			const results = sub(sub(group('update', 'share'), 'links'), 'results');
			expect(fieldsOf(results).map((field) => field.displayName)).toEqual([
				'Summary',
				'Charts',
				'Responses',
				'Leave Out Personal Data',
				'Response Filter',
			]);
			expect(fieldsOf(group(variant, 'share')).map((field) => field.name)).toEqual(
				variant === 'update' ? ['links', 'accessMode'] : ['accessMode'],
			);
			const access = sub(group(variant, 'share'), 'accessMode');
			expect(access.displayName).toBe('Access Control');
			expect((access.options as Array<{ value: string }>).map((option) => option.value)).toEqual(
				variant === 'update' ? ['', 'open', 'code', 'invite_only'] : ['open', 'code', 'invite_only'],
			);
		},
	);
	it.each(['create', 'update'] as const)(
		'sends all appearance values and false on %s',
		async (variant) => {
			expect(
				await run(variant, 'appearance', {
					branding: { logoUrl: 'https://cdn.example.com/logo.png', hideBranding: false, primaryColor: '#123456' },
					template: 'modern',
					displayMode: 'all',
					additionalOptions: { showProgress: false, showQuestionNumbers: false },
				}),
			).toEqual({
				appearance: {
					branding: {
						primary_color: '#123456',
						logo_url: 'https://cdn.example.com/logo.png',
						hide_branding: false,
					},
					template: 'modern',
					display_mode: 'all',
					additional_options: { show_progress: false, show_question_numbers: false },
				},
			});
		},
	);
	it('preserves logo removal and omits empty groups without default booleans', async () => {
		expect(await run('update', 'appearance', { branding: { headerImageUrl: 'null' } })).toEqual({
			appearance: { branding: { header_image_url: null } },
		});
		expect(
			await run('update', 'appearance', { branding: { headerImagePosition: { position: { x: 0, y: 1 } } } }),
		).toEqual({ appearance: { branding: { header_image_position: { x: 0, y: 1 } } } });
		expect(
			await run('create', 'appearance', {
				branding: {
					headerImageUrl: 'https://example.com/header.png',
					headerImagePosition: { position: { x: 1, y: 0 } },
				},
			}),
		).toEqual({
			appearance: {
				branding: { header_image_url: 'https://example.com/header.png', header_image_position: { x: 1, y: 0 } },
			},
		});
		// On Create a position needs the image it places.
		await expect(
			run('create', 'appearance', { branding: { headerImagePosition: { position: { x: 1, y: 0 } } } }),
		).rejects.toThrow(/"Header Image Position" needs "Header Image URL"/);
		expect(await run('update', 'appearance', { branding: { logoUrl: 'null' } })).toEqual({
			appearance: { branding: { logo_url: null } },
		});
		expect(await run('update', 'appearance', { branding: { logoUrl: null } })).toEqual({
			appearance: { branding: { logo_url: null } },
		});
		expect(
			await run('update', 'settings', { participation: { schedule: { startAt: null, endAt: null } } }),
		).toEqual({
			settings: { participation: { schedule: { start_at: null, end_at: null } } },
		});
		for (const [variant, names] of [
			['create', ['appearance', 'settings', 'endPage', 'welcomePage']],
			['update', ['appearance', 'settings', 'share', 'endPage', 'welcomePage']],
		] as const)
			for (const name of names) expect(await run(variant, name, {})).toEqual({});
		expect(await run('create', 'settings', { general: { title: '' }, mode: {} })).toEqual({});
	});
	it('writes settings with quiz/live null, false and empty recipients', async () => {
		expect(
			await run('update', 'settings', {
				mode: {
					surveyMode: '',
					quiz: { removePassThreshold: true, showScore: false },
					live: { durationSeconds: 'none', presentationAfterParticipation: false },
				},
				general: { title: 'Poll', autoAdvance: false },
				language: { additionalLocales: [] },
				notifications: { newResponse: { enabled: false, recipientUserIds: [] } },
			}),
		).toEqual({
			settings: {
				mode: {
					quiz: { pass_threshold: null, show_score: false },
					live: { duration_seconds: null, presentation_after_participation: false },
				},
				general: { title: 'Poll', auto_advance: false },
				language: { additional_locales: [] },
				notifications: { new_response: { enabled: false } },
			},
		});
		expect(
			await run('update', 'settings', { mode: { surveyMode: 'quiz' }, notifications: { newResponse: { recipientUserIds: [] } } }),
		).toEqual({
			settings: { mode: { survey_mode: 'quiz' }, notifications: { new_response: { recipient_user_ids: [] } } },
		});
	});
	it.each(['create', 'update'] as const)(
		'puts the run window and the response limit in Settings → Participation on %s',
		async (variant) => {
			expect(
				await run(variant, 'settings', {
					general: { title: 'Poll' },
					participation: {
						schedule: { enabled: true, startAt: 'null', endAt: '2026-12-31T00:00:00Z' },
						responseLimit: { enabled: true, maxResponses: 12 },
					},
				}),
			).toEqual({
				settings: {
					general: { title: 'Poll' },
					participation: {
						schedule: { start_at: null, end_at: '2026-12-31T00:00:00Z' },
						response_limit: { enabled: true, limit: 12 },
					},
				},
			});
		},
	);
	it.each(['create', 'update'] as const)(
		'puts one response per browser in Settings → Participation on %s',
		async (variant) => {
			for (const oncePerBrowser of [true, false])
				expect(
					await run(variant, 'settings', {
						participation: {
							responseLimit: { enabled: true, maxResponses: 12 },
							oncePerBrowser: { enabled: oncePerBrowser },
						},
					}),
				).toEqual({
					settings: {
						participation: {
							response_limit: { enabled: true, limit: 12 },
							once_per_browser: { enabled: oncePerBrowser },
						},
					},
				});
		},
	);
	it('offers and sends immediate schedule and sharing in AI edit mode', async () => {
		expect(
			await run('update', 'settings', { participation: { schedule: { startAt: 'null' } } }, {}, 'ai'),
		).toEqual({
			settings: { participation: { schedule: { start_at: null } } },
		});
		expect(await run('update', 'settings', { participation: { schedule: { enabled: false } } }, {}, 'ai')).toEqual({
			settings: { participation: { schedule: { start_at: null, end_at: null } } },
		});
		expect(await run('update', 'share', { links: { presentation: true } }, {}, 'ai')).toEqual({
			share: { links: { presentation: {} } },
		});
		const ai = container('update', 'ai').options as INodeProperties[];
		expect(ai.map((field) => field.name)).toEqual(['settings', 'share']);
		const settings = group('update', 'settings', 'ai');
		expect(fieldsOf(settings).map((field) => field.name)).toEqual(['participation']);
		expect(fieldsOf(sub(settings, 'participation')).map((field) => field.name)).toEqual(['schedule']);
		expect(fieldsOf(sub(sub(settings, 'participation'), 'schedule')).map((field) => field.name)).toEqual([
			'enabled',
			'startAt',
			'endAt',
		]);
		expect(fieldsOf(group('update', 'share', 'ai')).map((field) => field.name)).toEqual(['links']);
		expect(fieldsOf(sub(group('update', 'share', 'ai'), 'links')).map((field) => field.name)).toEqual([
			'participant',
			'presentation',
			'results',
		]);
	});
	it('keeps create question-position references when compiling canonical settings', async () => {
		expect(
			await run(
				'create',
				'settings',
				{
					language: { multiLanguageEnabled: true, additionalLocales: ['fr-FR', 'en-GB'] },
					notifications: {
						confirmation: { enabled: true, emailQuestionPosition: 1, subject: 'Thanks', body: 'Done' },
					},
				},
				{ questions: [{ type: 'email', question: 'Email?' }] },
			),
		).toEqual({
			questions: [{ type: 'email', question: 'Email?', ref: 'question-1' }],
			settings: {
				language: { multi_language_enabled: true, additional_locales: ['fr-FR', 'en-GB'] },
				notifications: {
					confirmation: { enabled: true, email_question_id: 'question-1', subject: 'Thanks', body: 'Done' },
				},
			},
		});
	});
	it.each(['create', 'update'] as const)(
		'sends the welcome and end page title alignment on %s',
		async (variant) => {
			const enabled = variant === 'create' ? { enabled: true } : {};
			expect(await run(variant, 'welcomePage', { titleAlignment: 'left' })).toEqual({
				welcome_page: { ...enabled, title_alignment: 'left' },
			});
			expect(await run(variant, 'endPage', { titleAlignment: 'justify' })).toEqual({
				end_page: { ...enabled, title_alignment: 'justify' },
			});
		},
	);
	it.each(['create', 'update'] as const)(
		'sends the end page Button and Redirect with one mapping on %s',
		async (variant) => {
			const enabled = variant === 'create' ? { enabled: true } : {};
			const dialog = (settings: IDataObject) => ({ settings });
			expect(
				await run(variant, 'endPage', dialog({ buttonAction: 'default', customButtonText: 'Go', customButtonUrl: 'https://a.example' })),
			).toEqual({
				end_page: { ...enabled, settings: { show_custom_button: false, hide_default_button: false } },
				settings: { url_params: { outgoing: { action: 'none' } } },
			});
			expect(await run(variant, 'endPage', dialog({ buttonAction: 'none' }))).toEqual({
				end_page: { ...enabled, settings: { show_custom_button: false, hide_default_button: true } },
			});
			expect(
				await run(
					variant,
					'endPage',
					dialog({ buttonAction: 'own', customButtonUrl: 'https://a.example', customButtonText: 'Go', redirectDelaySeconds: 5 }),
				),
			).toEqual({
				end_page: { ...enabled, settings: { custom_button_text: 'Go' } },
				settings: { url_params: { outgoing: { action: 'own_button', url: 'https://a.example' } } },
			});
			expect(
				await run(
					variant,
					'endPage',
					dialog({ buttonAction: 'redirect', customButtonUrl: 'https://a.example', redirectDelaySeconds: 5, customButtonText: 'Go' }),
				),
			).toEqual({
				...(variant === 'create' ? { end_page: enabled } : {}),
				settings: { url_params: { outgoing: { action: 'redirect', url: 'https://a.example', delay_seconds: 5 } } },
			});
			expect(await run(variant, 'endPage', { title: 'Bye', settings: { showTitle: false, showDescription: true } })).toEqual({
				end_page: { ...enabled, title: 'Bye', settings: { show_title: false, show_description: true } },
			});
		},
	);
	it('sends no end page content on an AI create that sets only the dialog or the target', async () => {
		// `enabled` and `end_page.settings` join the generated end page; only a title,
		// alignment or description the author wrote replaces it. So only that content and
		// your own button, which needs the page, switch it on.
		expect(
			await run(
				'create',
				'endPage',
				{ settings: { buttonAction: 'own', customButtonUrl: 'https://a.example', customButtonText: 'Go' } },
				{},
				'ai',
			),
		).toEqual({
			end_page: { enabled: true, settings: { custom_button_text: 'Go' } },
			settings: { url_params: { outgoing: { action: 'own_button', url: 'https://a.example' } } },
		});
		expect(
			await run(
				'create',
				'endPage',
				{ settings: { buttonAction: 'redirect', customButtonUrl: 'https://a.example', redirectDelaySeconds: 0 } },
				{},
				'ai',
			),
		).toEqual({
			settings: { url_params: { outgoing: { action: 'redirect', url: 'https://a.example', delay_seconds: 0 } } },
		});
		expect(await run('create', 'endPage', { settings: { showTitle: false } }, {}, 'ai')).toEqual({
			end_page: { settings: { show_title: false } },
		});
		expect(await run('create', 'endPage', { settings: { buttonAction: 'default' } }, {}, 'ai')).toEqual({
			end_page: { settings: { show_custom_button: false, hide_default_button: false } },
			settings: { url_params: { outgoing: { action: 'none' } } },
		});
		expect(await run('create', 'endPage', { enabled: false }, {}, 'ai')).toEqual({ end_page: { enabled: false } });
		expect(await run('create', 'endPage', { title: 'Bye', settings: { showTitle: false } }, {}, 'ai')).toEqual({
			end_page: { enabled: true, title: 'Bye', settings: { show_title: false } },
		});
		// Your own button chosen under Settings → URL Parameters switches the page on too.
		const dialogOnly = await run('create', 'endPage', { settings: { showTitle: false } }, {}, 'ai');
		expect(await run('create', 'settings', { urlParams: { outgoing: { action: 'own_button' } } }, dialogOnly, 'ai')).toEqual({
			end_page: { enabled: true, settings: { show_title: false } },
			settings: { url_params: { outgoing: { action: 'own_button' } } },
		});
	});
	it.each(['create', 'update'] as const)(
		'brings the empirio.ai button back from No Button on %s: the target off and both button flags off',
		async (variant) => {
			// `outgoing.action: "none"` alone acts only while a target is on, so a stored
			// No Button would stay.
			const body = await run(variant, 'endPage', { settings: { buttonAction: 'default' } });
			expect(body.settings).toEqual({ url_params: { outgoing: { action: 'none' } } });
			expect((body.end_page as IDataObject).settings).toEqual({
				show_custom_button: false,
				hide_default_button: false,
			});
		},
	);
	it('refuses an end page delay outside 0 to 30 seconds', async () => {
		await expect(
			run('update', 'endPage', { settings: { buttonAction: 'redirect', redirectDelaySeconds: 31 } }),
		).rejects.toThrow(/"Redirect After \(Seconds\)" has to be a whole number from 0 to 30/);
	});
	it('reads only what the evaluated choice shows when Button and Redirect is an expression', async () => {
		const { context } = createMockContext({
			parameters: {
				mode: 'manual',
				updateFields: {
					endPage: { settings: { buttonAction: 'none', customButtonUrl: 'https://a.example', customButtonText: 'Go', redirectDelaySeconds: 4 } },
				},
			},
		});
		let request: IHttpRequestOptions = { url: '', body: {} };
		for (const action of group('update', 'endPage').routing!.send!.preSend!) request = await action.call(context, request);
		expect(request.body).toEqual({ end_page: { settings: { show_custom_button: false, hide_default_button: true } } });
	});
	it('refuses an end page and a URL-parameter card that disagree, by the fields the author filled in', async () => {
		const redirect = await run('update', 'endPage', { settings: { buttonAction: 'redirect', redirectDelaySeconds: 4 } });
		expect(
			await run('update', 'settings', { urlParams: { outgoing: { action: 'redirect', delaySeconds: 4 } } }, redirect),
		).toEqual({ settings: { url_params: { outgoing: { action: 'redirect', delay_seconds: 4 } } } });
		await expect(
			run('update', 'settings', { urlParams: { outgoing: { action: 'own_button' } } }, redirect),
		).rejects.toThrow(
			'End Page → Settings → Button and Redirect is "Redirect", but Settings → URL Parameters → Outgoing → Target Address After Submitting is "Your Own Button"',
		);
		await expect(
			run('update', 'settings', { urlParams: { outgoing: { action: 'redirect', delaySeconds: 5 } } }, redirect),
		).rejects.toThrow(
			'End Page → Settings → Redirect After (Seconds) is 4, but Settings → URL Parameters → Outgoing → Redirect After (Seconds) is 5',
		);
		const defaultButton = await run('update', 'endPage', { settings: { buttonAction: 'default' } });
		await expect(
			run('update', 'settings', { urlParams: { outgoing: { action: 'redirect' } } }, defaultButton),
		).rejects.toThrow(
			'End Page → Settings → Button and Redirect is "empirio.ai Button", but Settings → URL Parameters → Outgoing → Target Address After Submitting is "Automatic Redirect"',
		);
		const noButton = await run('update', 'endPage', { settings: { buttonAction: 'none' } });
		expect(await run('update', 'settings', { urlParams: { outgoing: { action: 'none' } } }, noButton)).toMatchObject({
			settings: { url_params: { outgoing: { action: 'none' } } },
		});
		for (const outgoingAction of ['redirect', 'own_button'])
			await expect(run('update', 'settings', { urlParams: { outgoing: { action: outgoingAction } } }, noButton)).rejects.toThrow(
				/End Page → Settings → Button and Redirect is "No Button", but Settings → URL Parameters → Outgoing → Target Address After Submitting is "(Automatic Redirect|Your Own Button)"/,
			);
		const own = await run('update', 'endPage', { settings: { buttonAction: 'own', customButtonUrl: 'https://a.example' } });
		await expect(
			run('update', 'settings', { urlParams: { outgoing: { action: 'own_button', url: 'https://b.example' } } }, own),
		).rejects.toThrow(
			'End Page → Settings → Target Address is "https://a.example", but Settings → URL Parameters → Outgoing → Target Address is "https://b.example"',
		);
	});
	it('refuses your own button with the end page off and switches a new end page on for it', async () => {
		await expect(
			run('update', 'endPage', { enabled: false, settings: { buttonAction: 'own' } }),
		).rejects.toThrow(/"Your Own Button" needs the end page/);
		const off = await run('update', 'endPage', { enabled: false });
		await expect(run('update', 'settings', { urlParams: { outgoing: { action: 'own_button' } } }, off)).rejects.toThrow(
			/"Your Own Button" needs the end page/,
		);
		// A create needs the end page switched on in the same request, so your own button
		// switches it on in either mode, unless End Page is off.
		for (const mode of ['manual', 'ai'])
			expect(await run('create', 'settings', { urlParams: { outgoing: { action: 'own_button' } } }, {}, mode)).toEqual({
				end_page: { enabled: true },
				settings: { url_params: { outgoing: { action: 'own_button' } } },
			});
		for (const mode of ['manual', 'ai']) {
			const off = await run('create', 'endPage', { enabled: false }, {}, mode);
			await expect(
				run('create', 'settings', { urlParams: { outgoing: { action: 'own_button' } } }, off, mode),
			).rejects.toMatchObject({
				message: '"Your Own Button" needs the end page',
				description: expect.stringMatching(/End Page → End Page is off/),
			});
			await expect(
				run('create', 'endPage', { enabled: false, settings: { buttonAction: 'own' } }, {}, mode),
			).rejects.toThrow(/"Your Own Button" needs the end page/);
		}
		const page = await run('create', 'endPage', { title: 'Bye' });
		expect(await run('create', 'settings', { urlParams: { outgoing: { action: 'own_button' } } }, page)).toEqual({
			end_page: { enabled: true, title: 'Bye' },
			settings: { url_params: { outgoing: { action: 'own_button' } } },
		});
	});
	it('offers Auto Advance and the languages alike on Create and Update', () => {
		for (const [card, name] of [
			['general', 'autoAdvance'],
			['language', 'additionalLocales'],
			['language', 'multiLanguageEnabled'],
		]) {
			const pick = (variant: 'create' | 'update') => {
				const field = sub(sub(group(variant, 'settings'), card), name);
				return { displayName: field.displayName, type: field.type, default: field.default, options: field.options };
			};
			expect(pick('create'), name).toEqual(pick('update'));
		}
		expect(sub(sub(group('create', 'settings'), 'general'), 'autoAdvance').default).toBe(true);
	});
	it('puts the URL-parameter card in Settings and preserves empty list removal', async () => {
		const endPage = fieldsOf(sub(group('update', 'endPage'), 'settings')).map((field) => field.name);
		for (const moved of ['redirectParameters', 'autoRedirect', 'showButton', 'hideDefaultButton'])
			expect(endPage).not.toContain(moved);
		expect(endPage).toContain('redirectDelaySeconds');
		expect(
			await run('update', 'settings', {
				urlParams: { outgoing: { parameters: { parameter: [] } } },
			}),
		).toEqual({
			settings: { url_params: { outgoing: { parameters: [] } } },
		});
		expect(
			await run('update', 'settings', {
				urlParams: {
					incoming: { parameters: { parameter: [] } },
					outgoing: { action: 'redirect', url: 'https://example.com', delaySeconds: 5 },
				},
			}),
		).toEqual({
			settings: {
				url_params: {
					incoming: { parameters: [] },
					outgoing: { action: 'redirect', url: 'https://example.com', delay_seconds: 5 },
				},
			},
		});
	});
	it('requires a manual canonical title and preserves canonical quiz builder mode', async () => {
		const { context } = createMockContext({
			parameters: {
				mode: 'manual',
				additionalFields: { settings: { general: { title: 'Quiz' }, mode: { surveyMode: 'quiz' } } },
				questionsBuilder: {
					question: [{ type: 'yes-no', question: 'True?', scoreQuestion: false }],
				},
			},
		});
		await expect(requireTitleInManualMode.call(context, { url: '' })).resolves.toEqual({ url: '' });
		const result = await buildQuestionsIntoBody.call(context, { url: '' });
		expect((result.body as IDataObject).questions).toEqual([
			{ type: 'yes-no', question: 'True?', scoring: { enabled: false } },
		]);
	});
});
