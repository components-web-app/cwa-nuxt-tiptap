// Builds a version's one save from one snapshot of its room: the component write carrying its state, If-Match on both, when the HTML changed, a state-only write when it did not.
import * as Y from 'yjs'
import { encodeStateBlob } from '../text/state-blob'
import type { OwnerRequest } from '../linking/relay-write'
import type { Sent } from './classify'

type Html = string | null

export interface Projection { toHtml: (doc: Y.Doc) => Html, hash: (html: Html) => string }

export interface Held {
  iri: string
  field: string
  epoch: number
  published: boolean
  beside?: string
  component: { version: number, html: Html }
  row: { iri: string, version: number } | undefined
}

export function snapshotOf(y: Uint8Array) {
  const doc = new Y.Doc({ gc: false })
  Y.applyUpdate(doc, y)
  return Y.snapshot(doc)
}

export function oneSave(doc: Y.Doc, held: Held, term: number, texts: Projection, background: boolean): { request: OwnerRequest, sent: Sent, state: string } {
  const y = Y.encodeStateAsUpdate(doc)
  const snapshot = Y.encodeSnapshot(Y.snapshot(doc))
  const html = texts.toHtml(doc)
  const htmlHash = texts.hash(html)
  const state = encodeStateBlob({ y, epoch: held.epoch, term, beside: held.beside })
  const sent = { y, snapshot, html, htmlHash }
  if (html !== held.component.html) {
    return { state, sent, request: { kind: 'write', iri: held.iri, ...(held.published && { published: true }), ifMatch: `"${held.component.version}"`, background, body: { [held.field]: html, collaborationStates: { [held.field]: { state, htmlHash, ...(held.row && { version: held.row.version }) } } } } }
  }
  if (!held.row) {
    return { state, sent, request: { kind: 'createRow', iri: held.iri, background, body: { state, htmlHash, forVersion: held.component.version } } }
  }
  return { state, sent, request: { kind: 'writeRow', iri: held.iri, row: held.row.iri, ifMatch: `"${held.row.version}"`, background, body: { state, htmlHash } } }
}
