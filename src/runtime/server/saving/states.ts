// Where the API keeps each text's collaboration states, and the fields that name a state's component or page data and field.
export const STATES = '/_/collaboration_states'

export const stateOf = (iri: string, field: string) => ({ [iri.includes('/page_data/') ? 'pageData' : 'component']: iri, field })
