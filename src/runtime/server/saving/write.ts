// Builds a save's one write from the state, snapshot and HTML it was given, taken together, and the version it goes to, writing only the row when the version holds that HTML in whatever form the API stored it, over that version's stored row even when it can't be used, a save carrying an op's edit the room doesn't hold yet writing its HTML alone, leaving the row as it was, and being the one save sent again when its outcome is unknown.
import type { StateBlob, TextBlobs } from '../text/state-blob'
import type { Fresh, OwnerTexts, SaveInput, Target } from '../owner/core'
import type { WriteOf } from './api-writes'

export interface Write extends WriteOf { input: SaveInput }

export function buildWrite({ input, target, field, blob, blobs, texts, background, readBack }: { input: SaveInput, target: Target, field: string, blob: Omit<StateBlob, 'y'>, blobs: TextBlobs, texts: Pick<OwnerTexts, 'hash' | 'same'>, background: boolean, readBack: () => Promise<Fresh> }): Write {
  const htmlHash = texts.hash(input.html)
  const state = blobs.encode({ ...blob, y: input.y }, htmlHash)
  const written = { input, state, htmlHash, html: input.html, resend: !!input.edit, readBack }
  const row = target.row ?? target.unread
  if (input.edit) {
    return { ...written, request: { kind: 'write', iri: target.iri, ifMatch: `"${target.version}"`, background, body: { [field]: input.html } } }
  }
  if (!texts.same(input.html, target.html)) {
    const version = target.draft || !target.publishable ? row?.version : undefined
    return { ...written, request: { kind: 'write', iri: target.iri, ifMatch: `"${target.version}"`, background, body: { [field]: input.html, collaborationStates: { [field]: { state, htmlHash, ...(version !== undefined && { version }) } } } } }
  }
  if (!row) {
    return { ...written, request: { kind: 'createRow', iri: target.iri, background, body: { state, htmlHash, forVersion: target.version } } }
  }
  return { ...written, request: { kind: 'writeRow', iri: target.iri, row: row.iri, ifMatch: `"${row.version}"`, background, body: { state, htmlHash } } }
}
