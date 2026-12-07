import type { IDataObject, INodeProperties } from 'n8n-workflow';

/** Ranking uses sortable rows: a multi-select does not promise selection order. */
export function correctOrderField(update = false): INodeProperties {
	return {
		displayName: 'Correct Order',
		name: 'correctOrder',
		type: 'fixedCollection',
		typeOptions: { multipleValues: true, sortable: true },
		placeholder: 'Add Option',
		default: {},
		description: 'Quizzes only, scored Ranking questions. Add every option exactly once in the correct order; drag rows to reorder. An exact ordered match earns all points. Leave empty to keep an unfinished draft (or the current solution on update).',
		options: [{
			name: 'entry',
			displayName: 'Option',
			values: [{
				displayName: update ? 'Option Name or ID' : 'Option Label or Reference',
				name: 'optionId',
				type: update ? 'options' : 'string',
				default: '',
				required: true,
				...(update ? { typeOptions: { loadOptionsMethod: 'getRankingOptions', loadOptionsDependsOn: ['surveyId.value'] } } : {}),
				description: update
					? 'Choose an option of the question being updated. The list groups options by ranking question. You can also map an option ID using an <a href="https://docs.n8n.io/code/expressions/">expression</a>.'
					: 'Exact, case-sensitive Answer Options label or its generated reference (option-1, option-2, …). References distinguish repeated labels.',
			}],
		}],
	};
}

export function readCorrectOrder(value: unknown, fail: (message: string) => never): string[] {
	const entries = (value as IDataObject | undefined)?.entry;
	if (entries === undefined) return [];
	if (!Array.isArray(entries)) return fail('Correct Order must be a list of option rows');
	const order = entries.map(entry => String((entry as IDataObject).optionId ?? '').trim());
	if (order.some(id => !id) || new Set(order).size !== order.length)
		return fail('Correct Order must contain every option exactly once, with no empty or repeated entry');
	return order;
}
