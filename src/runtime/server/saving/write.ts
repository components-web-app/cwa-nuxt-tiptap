// Builds a save's one request from the state, snapshot and HTML it was given, taken together, and the version it goes to, over that version's stored row even when it can't be used, a save carrying an op's edit the room doesn't hold yet writing its HTML alone and leaving the row as it was, and sends it only while the owner still holds the text.
import type { StateBlob, TextBlobs } from '../text/state-blob'
import type { Answer, OwnerRequest } from '../linking/relay-write'
import type { Html, SaveInput, SaverDeps, Target } from '../owner/core'
import type { Holder } from './proxy'

export interface Write { request: OwnerRequest, state: string, htmlHash: string, input: SaveInput }

export function buildWrite({ input, target, field, blob, blobs, hash, background }: { input: SaveInput, target: Target, field: string, blob: Omit<StateBlob, 'y'>, blobs: TextBlobs, hash: (html: Html) => string, background: boolean }): Write {
  const htmlHash = hash(input.html)
  const state = blobs.encode({ ...blob, y: input.y }, htmlHash)
  const written = { input, state, htmlHash }
  const row = target.row ?? target.unread
  if (input.edit) {
    return { ...written, request: { kind: 'write', iri: target.iri, ifMatch: `"${target.version}"`, background, body: { [field]: input.html } } }
  }
  if (input.html !== target.html) {
    const version = target.draft || !target.publishable ? row?.version : undefined
    return { ...written, request: { kind: 'write', iri: target.iri, ifMatch: `"${target.version}"`, background, body: { [field]: input.html, collaborationStates: { [field]: { state, htmlHash, ...(version !== undefined && { version }) } } } } }
  }
  if (!row) {
    return { ...written, request: { kind: 'createRow', iri: target.iri, background, body: { state, htmlHash, forVersion: target.version } } }
  }
  return { ...written, request: { kind: 'writeRow', iri: target.iri, row: row.iri, ifMatch: `"${row.version}"`, background, body: { state, htmlHash } } }
}

export async function sendWrite(deps: Pick<SaverDeps, 'acting' | 'request'>, request: OwnerRequest, holder: Holder): Promise<Answer | undefined> {
  return deps.acting() ? deps.request(request, request.iri, holder) : undefined
}
