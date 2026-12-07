import {
	NodeApiError,
	NodeConnectionTypes,
	NodeOperationError,
	type IDataObject,
	type IHookFunctions,
	type JsonObject,
	type INodeType,
	type INodeTypeDescription,
	type IWebhookFunctions,
	type IWebhookResponseData,
} from 'n8n-workflow';

import { CREDENTIAL_TYPES, NODE_DESCRIPTION } from '../shared/constants';
import { searchSurveys, surveyLocator } from '../EmpirioAi/SurveyLocator';
import { type AnswerCellEntry, buildFlatAnswers } from '../shared/flat-answers';
import { readChoice, readToggle } from '../shared/parameters';
import { verifyWebhookSignature } from '../shared/signature';
import { empirioApiRequest, toSurveyId } from '../shared/transport';

interface RegisteredWebhook {
	id: string;
	endpoint_url: string;
}

/**
 * The delivery fields the Flat Answers output reads. A delivery carries more
 * (`event`, `survey_title`, the survey-mode metadata, …) and may gain fields
 * later; the flat item passes all of them through unread.
 */
interface DeliveryBody {
	[key: string]: unknown;
	response?: {
		[key: string]: unknown;
		quiz_result?: QuizResult | null;
		answers?: AnswerCellEntry[];
		answers_flat?: IDataObject;
	};
}

/**
 * Response fields the flat item does not lift: it emits their content as the
 * readable title keys instead. Full Payload keeps both.
 */
const REPLACED_BY_TITLE_KEYS = new Set(['answers', 'answers_by_title']);

/**
 * The Flat Answers item: every delivery field with `response` lifted to the
 * root, the quiz grade as flat keys, and the answers keyed by question title.
 *
 * Built by subtraction rather than by listing the fields, so a field the API
 * adds to the delivery arrives without a node release. The keys present are
 * reserved before the titles claim theirs, so a question titled like any of
 * them gets the numeric suffix instead of overwriting it.
 */
function flatItem(body: DeliveryBody, includeUnanswered: boolean): IDataObject {
	const { response: delivered, ...envelope } = body;
	const response = delivered ?? {};
	const lifted = Object.fromEntries(
		Object.entries(response).filter(([key]) => !REPLACED_BY_TITLE_KEYS.has(key)),
	);
	const answersFlat = response.answers_flat ?? {};
	const metadata: IDataObject = {
		...(envelope as IDataObject),
		...(lifted as IDataObject),
		...flatQuizResult(response.quiz_result),
		answers_flat: answersFlat,
	};
	return {
		...metadata,
		...buildFlatAnswers(
			answersFlat,
			response.answers ?? [],
			includeUnanswered,
			Object.keys(metadata),
		),
	};
}

/** The grade of a quiz response, as the delivery carries it under `response.quiz_result`. */
interface QuizResult {
	score?: number;
	max_score?: number;
	percentage?: number;
	passed?: boolean | null;
	definition_version?: number;
}

/**
 * The quiz grade as flat keys, beside the other metadata of a Flat Answers
 * item.
 *
 * These convenient aliases accompany the structured `quiz_result`. An absent
 * grade omits the aliases; a null grade keeps all five as null.
 */
function flatQuizResult(result: QuizResult | null | undefined): IDataObject {
	if (result === undefined) return {};
	return {
		quiz_score: result?.score ?? null,
		quiz_max_score: result?.max_score ?? null,
		quiz_percentage: result?.percentage ?? null,
		quiz_passed: result?.passed ?? null,
		quiz_definition_version: result?.definition_version ?? null,
	};
}

/** Read the webhook ID persisted for this node, if there is one. */
function storedWebhookId(webhookData: IDataObject): string | undefined {
	return typeof webhookData.webhookId === 'string' && webhookData.webhookId.length > 0
		? webhookData.webhookId
		: undefined;
}

/** Read the signing secret persisted for this node, if there is one. */
function storedSecret(webhookData: IDataObject): string | undefined {
	return typeof webhookData.secret === 'string' && webhookData.secret.length > 0
		? webhookData.secret
		: undefined;
}

/**
 * Fetch a fresh signing secret for an existing webhook.
 *
 * empirio returns a webhook's secret exactly once, when the webhook is created.
 * When a workflow's stored secret is gone — the workflow was imported, the
 * static data was reset, or the webhook already existed on the survey — there
 * is no way to read the old secret back, so the only way to reach a state where
 * deliveries can be verified again is to rotate it.
 */
async function rotateSecret(context: IHookFunctions, webhookId: string): Promise<string> {
	const rotated = await empirioApiRequest.call(
		context,
		'POST',
		`/webhooks/${webhookId}/rotate-secret`,
	);

	const secret = rotated.secret;
	if (typeof secret !== 'string' || secret.length === 0) {
		throw new NodeApiError(context.getNode(), rotated as unknown as JsonObject, {
			message: 'empirio.ai did not return a webhook signing secret',
			description:
				'Without a signing secret the trigger cannot verify deliveries. Try activating the workflow again.',
		});
	}

	return secret;
}

export class EmpirioAiTrigger implements INodeType {
	description: INodeTypeDescription = {
		displayName: 'empirio.ai Trigger',
		name: 'empirioAiTrigger',
		icon: { light: 'file:../../icons/empirio.svg', dark: 'file:../../icons/empirio.dark.svg' },
		group: ['trigger'],
		version: 2,
		subtitle: 'Survey response submitted',
		// About the whole app, not this trigger: see NODE_DESCRIPTION.
		description: NODE_DESCRIPTION,
		defaults: {
			name: 'empirio.ai Trigger',
		},
		inputs: [],
		outputs: [NodeConnectionTypes.Main],
		credentials: [
			{
				name: CREDENTIAL_TYPES.oauth2Auto,
				required: true,
				displayOptions: { show: { authentication: ['oAuth2Auto'] } },
			},
			{
				name: CREDENTIAL_TYPES.apiKey,
				required: true,
				displayOptions: { show: { authentication: ['apiKey'] } },
			},
			{
				name: CREDENTIAL_TYPES.oauth2,
				required: true,
				displayOptions: { show: { authentication: ['oAuth2'] } },
			},
		],
		webhooks: [
			{
				name: 'default',
				httpMethod: 'POST',
				responseMode: 'onReceived',
				path: 'webhook',
			},
		],
		properties: [
			{
				displayName: 'Authentication',
				name: 'authentication',
				type: 'options',
				options: [
					{ name: 'OAuth2 (Automatic)', value: 'oAuth2Auto' },
					{
						name: 'API Key',
						value: 'apiKey',
					},
					{
						name: 'OAuth2 (Own Client)',
						value: 'oAuth2',
					},
				],
				default: 'apiKey',
			},
			surveyLocator,
			{
				// n8n's node panel names a trigger's entries after the options of
				// the parameter displayed as "Event" — without one it lists the
				// generic "On new empirio.ai event". empirio delivers a single event,
				// so there is nothing to choose yet.
				displayName: 'Event',
				name: 'event',
				type: 'options',
				noDataExpression: true,
				options: [
					{
						name: 'Response Submitted',
						value: 'survey.response.submitted',
						description: 'Triggers when a respondent submits a response to the survey',
					},
				],
				default: 'survey.response.submitted',
			},
			{
				displayName: 'Output',
				name: 'output',
				type: 'options',
				options: [
					{
						name: 'Flat Answers',
						value: 'flat',
						description:
							'One item per response holding answers keyed by question title, response metadata and quiz results. Readable and ready to map, but a question rename changes its title key.',
					},
					{
						name: 'Full Payload',
						value: 'full',
						description:
							'One item per response holding the complete delivery, including the per-cell answers array with the stable question, option, row and column IDs',
					},
				],
				default: 'flat',
				description: 'Shape of the emitted item',
			},
			{
				displayName: 'Options',
				name: 'options',
				type: 'collection',
				placeholder: 'Add option',
				default: {},
				options: [
					{
						displayName: 'Include Unanswered Questions',
						name: 'includeUnanswered',
						type: 'boolean',
						default: false,
						displayOptions: { show: { '/output': ['flat'] } },
						description:
							'Whether to emit a null for questions the respondent skipped or logic hid. Every response then yields the same keys, which keeps the columns of a downstream spreadsheet or database node aligned.',
					},
					{
						displayName: 'Label',
						name: 'label',
						type: 'string',
						default: '',
						placeholder: 'e.g. Ship responses to the CRM',
						description:
							'Name shown for this webhook in the empirio.ai dashboard. Defaults to the workflow name.',
					},
				],
			},
		],
	};

	methods = {
		listSearch: {
			searchSurveys,
		},
	};

	webhookMethods = {
		default: {
			/**
			 * Recognise a registration that already exists on the survey.
			 *
			 * Also recovers after the node's static data was lost, by matching the
			 * registered `endpoint_url` against this node's own webhook URL.
			 */
			async checkExists(this: IHookFunctions): Promise<boolean> {
				const webhookUrl = this.getNodeWebhookUrl('default');
				if (webhookUrl === undefined) {
					return false;
				}

				const webhookData = this.getWorkflowStaticData('node');
				const surveyId = toSurveyId(
					this,
					this.getNodeParameter('surveyId', undefined, { extractValue: true }),
				);

				const response = await empirioApiRequest.call(this, 'GET', `/surveys/${surveyId}/webhooks`);
				const registered = (response.webhooks ?? []) as RegisteredWebhook[];
				const match = registered.find((webhook) => webhook.endpoint_url === webhookUrl);

				if (match === undefined) {
					return false;
				}

				// A registration exists for this URL, but without a stored secret
				// this node cannot verify anything it receives. Report "not
				// registered" and let `create` adopt it: rotating here would be a
				// destructive write from what n8n calls as a probe, and it would
				// invalidate the secret held by whoever registered the URL first.
				// That is reachable — exporting and re-importing a workflow keeps
				// the node's webhook ID (so the callback URL is identical) but not
				// its static data, so the copy would silently take over the
				// original's deliveries.
				if (storedSecret(webhookData) === undefined) {
					return false;
				}

				webhookData.webhookId = match.id;
				return true;
			},

			async create(this: IHookFunctions): Promise<boolean> {
				const webhookUrl = this.getNodeWebhookUrl('default');
				if (webhookUrl === undefined) {
					throw new NodeOperationError(
						this.getNode(),
						'n8n did not provide a webhook URL for this node',
					);
				}

				const webhookData = this.getWorkflowStaticData('node');
				const surveyId = toSurveyId(
					this,
					this.getNodeParameter('surveyId', undefined, { extractValue: true }),
				);
				const options = this.getNodeParameter('options', {}) as { label?: string };
				const label = options.label?.trim();

				const response = await empirioApiRequest.call(
					this,
					'POST',
					`/surveys/${surveyId}/webhooks`,
					{
						endpoint_url: webhookUrl,
						label: label !== undefined && label.length > 0 ? label : this.getWorkflow().name,
						managed_by: 'n8n',
					},
				);

				const webhook = response.webhook as RegisteredWebhook | undefined;
				if (webhook?.id === undefined) {
					throw new NodeApiError(this.getNode(), response as unknown as JsonObject, {
						message: 'empirio.ai did not return a webhook ID',
					});
				}

				webhookData.webhookId = webhook.id;
				webhookData.secret =
					typeof response.secret === 'string' && response.secret.length > 0
						? response.secret
						: // `already_exists` — the secret of the existing registration was
							// only handed out once, so rotate to get one this node can verify with.
							await rotateSecret(this, webhook.id);

				return true;
			},

			async delete(this: IHookFunctions): Promise<boolean> {
				const webhookData = this.getWorkflowStaticData('node');
				const webhookId = storedWebhookId(webhookData);

				if (webhookId === undefined) {
					return true;
				}

				await empirioApiRequest.call(this, 'DELETE', `/webhooks/${webhookId}`);

				delete webhookData.webhookId;
				delete webhookData.secret;

				return true;
			},
		},
	};

	async webhook(this: IWebhookFunctions): Promise<IWebhookResponseData> {
		const webhookData = this.getWorkflowStaticData('node');
		const secret = storedSecret(webhookData);

		if (secret === undefined) {
			throw new NodeOperationError(
				this.getNode(),
				'No webhook signing secret is stored for this trigger',
				{
					description:
						'Deactivate and activate the workflow again so the trigger re-registers its webhook with empirio.ai.',
				},
			);
		}

		const headers = this.getHeaderData() as IDataObject;
		const request = this.getRequestObject();

		if (!verifyWebhookSignature(request.rawBody, headers['x-empirioai-signature'], secret)) {
			// Answer 401 rather than dropping the delivery silently. empirio treats
			// any 2xx as delivered and never retries, so a 200 here would discard
			// the response for good — and if this node's stored secret ever falls
			// out of step with the registration, *every* delivery would vanish
			// while both empirio and n8n reported a healthy connection. A 401 makes
			// empirio retry and then surface a failed delivery, which is the signal
			// the user needs.
			this.getResponseObject().status(401).json({ message: 'Invalid signature' });
			return { noWebhookResponse: true };
		}

		const body = this.getBodyData() as DeliveryBody;
		// Read as a choice: `output === 'flat'` used to answer every unexpected
		// value with the full payload, so a workflow asking for flat answers and
		// getting the raw delivery instead looked like a node that ignored its
		// own parameter.
		const output = readChoice(this, 'output', 'Output', ['flat', 'full'] as const, 'flat');

		// Read as a toggle, and only on the branch it applies to. This was the last
		// parameter in the package still read as `=== true`, which is a truthiness
		// test in disguise: stored as the string `"yes"` it switched the option
		// silently *off* and the trigger reported success. It fails closed, which is
		// the safe direction \u2014 but the option exists precisely to keep a downstream
		// spreadsheet's columns aligned, so dropping them in silence is the failure
		// its own description promises to prevent. The read stays inside the `flat`
		// branch because the option is not displayed for `full`, and a value left
		// behind by an earlier configuration should not fail a delivery that never
		// consults it.
		const includeUnanswered =
			output === 'flat' &&
			readToggle(this, 'options.includeUnanswered', 'Include Unanswered Questions');

		const json: IDataObject =
			output === 'flat' ? flatItem(body, includeUnanswered) : (body as IDataObject);

		return {
			workflowData: [this.helpers.returnJsonArray(json)],
		};
	}
}
