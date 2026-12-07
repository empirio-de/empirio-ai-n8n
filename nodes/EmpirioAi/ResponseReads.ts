// Response reads: the export format check and the guard against list options the API refuses
// together. Answer filters live in AnswerFilters.ts, shared with Get Stats.
import {
	NodeOperationError,
	type IExecuteSingleFunctions,
	type IHttpRequestOptions,
	type PreSendAction,
} from 'n8n-workflow';

import { readChoice, readToggle } from '../shared/parameters';

/**
 * The two exports offer different formats under one parameter name.
 *
 * `Export Responses` and `Export Charts` are separate operations, and both call
 * their format field `format` — the name the contract, the REST API, MCP and
 * Make all use. n8n stores parameters by name, so a workflow that picked `spss`
 * on Export Responses and then switched to Export Charts keeps `spss` and would
 * post it to the charts endpoint. Measured with `NodeHelpers.getNodeParameters`:
 * the value survives the switch.
 *
 * The API refuses it, but by then the run has failed with a message about a
 * field the author believes they set correctly. Catching it here names the
 * cause: the format belongs to the other operation.
 */
const EXPORT_FORMATS: Record<string, readonly string[]> = {
	exportResponses: ['csv', 'json', 'spss', 'xlsx'],
	exportCharts: ['chart_json', 'docx', 'pdf', 'pptx', 'pptx_images', 'zip_images'],
};

export const requireFormatOfThisExport: PreSendAction = async function (
	this: IExecuteSingleFunctions,
	requestOptions: IHttpRequestOptions,
): Promise<IHttpRequestOptions> {
	const operation = this.getNodeParameter('operation', '') as string;
	const allowed = EXPORT_FORMATS[operation];
	if (!allowed) return requestOptions;

	const format = this.getNodeParameter('format', '') as string;
	if (!format || allowed.includes(format)) return requestOptions;

	const other = Object.entries(EXPORT_FORMATS).find(
		([name, formats]) => name !== operation && formats.includes(format),
	);
	throw new NodeOperationError(this.getNode(), `Format "${format}" is not one this export offers`, {
		message: `"${format}" is not a format of ${operation === 'exportCharts' ? 'Export Charts' : 'Export Responses'}`,
		description: other
			? `It belongs to ${other[0] === 'exportCharts' ? 'Export Charts' : 'Export Responses'}. Both operations call the field Format, so the value stayed behind when the operation was switched — pick one of: ${allowed.join(', ')}.`
			: `Pick one of: ${allowed.join(', ')}.`,
	});
};

/**
 * Refuse the Get Many options the API answers 400 for together, before the request:
 *
 * - "Sort By" (quiz score or pass result) with "Include Incomplete
 *   Participations": quiz sorting covers submitted responses only.
 * - "Order: Ascending" with "Include Incomplete Participations": an ascending
 *   page is a descending window mirrored against the total, and the total
 *   counts only complete participations, so the mirrored window would slide off
 *   the end and drop the oldest rows.
 *
 * The options sit in one collection with nothing connecting them, so the
 * refusal names the fields the author filled in rather than arriving as an API
 * error. Order is not sent while Sort By is set, so Sort By is checked first.
 */
export const rejectIncompatibleListOptions: PreSendAction = async function (
	this: IExecuteSingleFunctions,
	requestOptions: IHttpRequestOptions,
): Promise<IHttpRequestOptions> {
	// Read through the checking readers: the guard and the wire take their value
	// from the same parameter, so a value the guard does not recognise is still
	// sent. `={{ "true" }}` on the toggle must not walk past the guard and arrive
	// at the API as `true`.
	const includeIncomplete = readToggle(
		this,
		'options.includeIncompleteParticipations',
		'Include Incomplete Participations',
	);
	if (!includeIncomplete) return requestOptions;

	const sortBy = readChoice(this, 'options.sortBy', 'Sort By', ['', 'score', 'passed'] as const, '');
	if (sortBy !== '') {
		throw new NodeOperationError(this.getNode(), 'Incompatible options', {
			message: '"Sort By" cannot be combined with "Include Incomplete Participations"',
			description:
				'Sorting by quiz score or pass result covers submitted responses only. Drop "Include Incomplete Participations", or set Sort By back to "Submission Time".',
		});
	}

	const order = readChoice(this, 'options.order', 'Order', ['asc', 'desc'] as const, 'desc');
	if (order !== 'asc') return requestOptions;

	throw new NodeOperationError(this.getNode(), 'Incompatible options', {
		message: '"Order: Ascending" cannot be combined with "Include Incomplete Participations"',
		description:
			'Leave Order at "Descending", or drop "Include Incomplete Participations". Row numbers are the newest-first rank under either order, so a descending page addresses exactly the same responses.',
	});
};
