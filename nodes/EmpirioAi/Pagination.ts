import {
	NodeOperationError,
	type DeclarativeRestApiSettings,
	type IDataObject,
	type IExecutePaginationFunctions,
	type IExecuteSingleFunctions,
	type INodeExecutionData,
	type PostReceiveAction,
} from 'n8n-workflow';

import { describeValue, readToggle } from '../shared/parameters';
import { unwrapEnvelope } from '../shared/transport';

interface OffsetPaginatorOptions {
	/** Key of the item array inside the response payload, e.g. `surveys`. */
	itemsProperty: string;
	/** Page size requested while `Return All` is on. Must be an API-accepted limit. */
	pageSize: number;
}

/**
 * Build an offset paginator for the empirio list endpoints.
 *
 * Both list endpoints page with `limit` + `offset` and report how far the
 * caller has got: `/surveys` returns a `total_count`, `/surveys/{id}/responses`
 * returns `has_more`. Either signal ends the loop, and a short or empty page
 * ends it too, so the paginator terminates even if neither field is present.
 *
 * Requires `routing.send.paginate: true` on the operation, a boolean
 * `returnAll` parameter on the node, and no `postReceive` root-property action
 * for the operation — the items are unwrapped here instead.
 */
export function getOffsetPaginator({ itemsProperty, pageSize }: OffsetPaginatorOptions) {
	return async function offsetPagination(
		this: IExecutePaginationFunctions,
		requestOptions: DeclarativeRestApiSettings.ResultOptions,
	): Promise<INodeExecutionData[]> {
		requestOptions.options.qs ??= {};

		// Read as a toggle rather than for truthiness: `as boolean` is an
		// assertion, and every non-empty string passes it, so `"false"` used to
		// turn a 50-row page into a walk over every response the survey has.
		const returnAll = readToggle(this, 'returnAll', 'Return All');
		const collected: INodeExecutionData[] = [];
		let offset = 0;
		let hasMore = true;

		do {
			requestOptions.options.qs.offset = offset;
			if (returnAll) {
				requestOptions.options.qs.limit = pageSize;
			}

			const pages = await this.makeRoutingRequest(requestOptions);

			hasMore = false;
			for (const page of pages) {
				const payload = unwrapEnvelope(page.json);
				const items = (payload[itemsProperty] ?? []) as IDataObject[];

				collected.push(...items.map((json) => ({ json })));
				offset += items.length;

				if (items.length === 0) {
					continue;
				}

				if (typeof payload.has_more === 'boolean') {
					hasMore = hasMore || payload.has_more;
				} else if (typeof payload.total_count === 'number') {
					hasMore = hasMore || collected.length < payload.total_count;
				} else {
					hasMore = hasMore || items.length === pageSize;
				}
			}
		} while (returnAll && hasMore);

		return collected;
	};
}

/** Read the Limit field, refusing a value that is not a positive whole number. */
function readLimit(context: IExecuteSingleFunctions): number {
	const raw = context.getNodeParameter('limit', 50);
	const value = typeof raw === 'string' ? Number(raw) : raw;
	if (typeof value === 'number' && Number.isInteger(value) && value >= 1) return value;

	throw new NodeOperationError(context.getNode(), 'Limit is not a positive whole number', {
		message: `"Limit" has to be a whole number from 1, not ${describeValue(raw)}`,
	});
}

/**
 * Keep the first Limit items of a list the API returns whole, unless Return
 * All is on. For the lists that have no paging of their own, such as folders.
 */
export const limitUnlessReturnAll: PostReceiveAction = async function (
	this: IExecuteSingleFunctions,
	items: INodeExecutionData[],
): Promise<INodeExecutionData[]> {
	if (readToggle(this, 'returnAll', 'Return All')) return items;
	return items.slice(0, readLimit(this));
};
