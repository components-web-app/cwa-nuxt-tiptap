// Builds a save's one request from the state, snapshot and HTML it was given, taken together, and the version it goes to, and sends it only while the owner still holds the text.
import { encodeStateBlob } from '../text/state-blob'
import type { StateBlob } from '../text/state-blob'
import type { Answer, OwnerRequest } from '../linking/relay-write'
import type { Html, SaveInput, SaverDeps, Target } from '../owner/core'
import type { Holder } from './proxy'

export interface Write { request: OwnerRequest, state: string, htmlHash: string, input: SaveInput }

export function buildWrite({ input, target, field, blob, hash, background }: { input: SaveInput, target: Target, field: string, blob: Omit<StateBlob, 'y'>, hash: (html: Html) => string, background: boolean }): Write {
  const state = encodeStateBlob({ ...blob, y: input.y })
  const htmlHash = hash(input.html)
  const written = { input, state, htmlHash }
  if (input.html !== target.html) {
    const version = target.draft || !target.publishable ? target.row?.version : undefined
    return { ...written, request: { kind: 'write', iri: target.iri, ifMatch: `"${target.version}"`, background, body: { [field]: input.html, collaborationStates: { [field]: { state, htmlHash, ...(version !== undefined && { version }) } } } } }
  }
  if (!target.row) {
    return { ...written, request: { kind: 'createRow', iri: target.iri, background, body: { state, htmlHash, forVersion: target.version } } }
  }
  return { ...written, request: { kind: 'writeRow', iri: target.iri, row: target.row.iri, ifMatch: `"${target.row.version}"`, background, body: { state, htmlHash } } }
}

export async function sendWrite(deps: Pick<SaverDeps, 'acting' | 'request'>, request: OwnerRequest, holder: Holder): Promise<Answer | undefined> {
  return deps.acting() ? deps.request(request, request.iri, holder) : undefined
}
