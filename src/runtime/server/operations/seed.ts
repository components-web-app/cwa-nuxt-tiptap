// Builds a version's seed for its next room in a scratch document: the state stored by the last save that landed, plus one diff to the new HTML, made by nobody's typing.
import * as Y from 'yjs'

type Html = string | null

export interface SeedTexts { replace: (doc: Y.Doc, html: Html) => void, toHtml: (doc: Y.Doc) => Html }

export function seedFrom(stored: Uint8Array, html: Html, texts: SeedTexts) {
  const doc = new Y.Doc({ gc: false })
  Y.applyUpdate(doc, stored)
  texts.toHtml(doc) === html || doc.transact(() => texts.replace(doc, html))
  const y = Y.encodeStateAsUpdate(doc)
  doc.destroy()
  return y
}
