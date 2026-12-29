// Tells what the API's answer to a save means, from its status and body and where the save was sent; a save with no answer never reaches it, its outcome being the API writes' to settle.
import type { RequestKind } from '../../co-editing/protocol'
import { MISDIRECTED } from '../linking/relay-write'
import type { Answer } from '../linking/relay-write'
import { invalidReason } from './api-errors'

export type Meaning
  = | { is: 'saved', item: unknown }
    | { is: 'drafted' }
    | { is: 'conflict' }
    | { is: 'draftGone' }
    | { is: 'gone' }
    | { is: 'refused', status: number }
    | { is: 'invalid', status: number, reason: string }
    | { is: 'trouble', status: number }
    | { is: 'misdirected' }

export interface SentTo { kind: RequestKind, iri: string, published: string }

const idOf = (body: unknown) => (body as { '@id'?: unknown } | undefined)?.['@id']

export function meaningOf({ status, body }: Answer, { kind, iri, published }: SentTo): Meaning {
  const toDraft = iri !== published
  if (status >= 200 && status < 300) {
    return { is: 'saved', item: body }
  }
  if (status === MISDIRECTED) {
    return { is: 'misdirected' }
  }
  if (status === 412) {
    return kind === 'write' && !toDraft && idOf(body) !== published ? { is: 'drafted' } : { is: 'conflict' }
  }
  if (status === 404) {
    return toDraft ? { is: 'draftGone' } : kind === 'write' ? { is: 'gone' } : { is: 'conflict' }
  }
  if (status === 401 || status === 403) {
    return { is: 'refused', status }
  }
  if (status === 422 && kind === 'createRow') {
    return { is: 'conflict' }
  }
  if (status >= 500) {
    return { is: 'trouble', status }
  }
  return { is: 'invalid', status, reason: invalidReason({ data: body }) }
}
