import type { INodeProperties } from 'n8n-workflow';

import { setSettingsCardIntoBody, type ModeSettingsVariant as Variant } from './ModeSettingsBody';
import { tabsParent } from './SurveyTabs';

export const POSITION_HINT =
	'Its position in the question list above, 1 for the first question. empirio.ai names that question in the request so the setting can point at it';

export function questionReference(
	variant: Variant,
	createName: string,
	updateName: string,
	label: string,
	purpose: string,
	loadOptionsMethod: string,
	extra: Partial<INodeProperties> = {},
): INodeProperties {
	if (variant === 'create') {
		return {
			displayName: `${label} Position`,
			name: createName,
			type: 'number',
			default: 1,
			typeOptions: { minValue: 1, numberPrecision: 0 },
			description: `${purpose}. ${POSITION_HINT}.`,
			...extra,
		};
	}
	return {
		displayName: `${label} Name or ID`,
		name: updateName,
		type: 'options',
		typeOptions: { loadOptionsDependsOn: ['surveyId.value'], loadOptionsMethod },
		default: '',
		description: `${purpose}, from the working draft. Choose from the list, or specify an ID using an <a href="https://docs.n8n.io/code/expressions/">expression</a>.`,
		...extra,
	};
}

/** The section's collection, built by its card's preSend. */
export function card(
	variant: Variant,
	name: string,
	displayName: string,
	description: string,
	options: INodeProperties[],
): INodeProperties {
	return {
		displayName,
		name,
		type: 'collection',
		placeholder: 'Add Field',
		default: {},
		routing: {
			send: {
				preSend: [setSettingsCardIntoBody(`${tabsParent(variant)}.settings.${name}`, name, variant)],
			},
		},
		description,
		options,
	};
}

/** An object of the API inside a card, as a collection its card's preSend reads. */
export function group(
	name: string,
	displayName: string,
	description: string,
	options: INodeProperties[],
	displayOptions?: INodeProperties['displayOptions'],
): INodeProperties {
	return {
		displayName,
		name,
		type: 'collection',
		placeholder: 'Add Field',
		default: {},
		...(displayOptions ? { displayOptions } : {}),
		description,
		options,
	};
}

