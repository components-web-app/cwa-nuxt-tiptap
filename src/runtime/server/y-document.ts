// Turns stored HTML into a field's Yjs document, the same way on every server, and changes to it into edits of that document.
import * as Y from 'yjs'
import type { Node } from '@tiptap/pm/model'
import { prosemirrorToYXmlFragment } from '@tiptap/y-tiptap'
import { hashText } from './hash'

export const FIELD = 'default'
const SEED_VERSION = 'cwa-yjs-seed:1:'

export function seedClientId(html: string) {
  return hashText(SEED_VERSION + html)
}

export function seedUpdate(html: string | null | undefined, content: Node, clientId = seedClientId(html || '')) {
  const doc = new Y.Doc()
  doc.clientID = clientId
  prosemirrorToYXmlFragment(content, doc.getXmlFragment(FIELD))
  return Y.encodeStateAsUpdate(doc)
}
