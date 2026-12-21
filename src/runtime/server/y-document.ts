// Turns stored HTML into a field's Yjs document, the same way on every server, and changes to it into edits of that document.
import * as Y from 'yjs'
import type { Node } from '@tiptap/pm/model'
import { prosemirrorToYXmlFragment, updateYFragment } from '@tiptap/y-tiptap'

export const FIELD = 'default'
const SEED_VERSION = 'cwa-yjs-seed:1:'

export function seedClientId(html: string) {
  let hash = 0x811C9DC5
  for (const char of SEED_VERSION + html) {
    hash = Math.imul(hash ^ char.charCodeAt(0), 0x01000193) >>> 0
  }
  return hash || 1
}

export function seedUpdate(html: string | null | undefined, content: Node, clientId = seedClientId(html || '')) {
  const doc = new Y.Doc()
  doc.clientID = clientId
  prosemirrorToYXmlFragment(content, doc.getXmlFragment(FIELD))
  return Y.encodeStateAsUpdate(doc)
}

export function htmlEdit(base: Uint8Array, content: Node, clientId?: number) {
  const fork = new Y.Doc()
  fork.clientID = clientId ?? fork.clientID
  Y.applyUpdate(fork, base)
  const before = Y.encodeStateVector(fork)
  updateYFragment(fork, fork.getXmlFragment(FIELD), content, { mapping: new Map(), isOMark: new Map() })
  const edit = Y.encodeStateAsUpdate(fork, before)
  fork.destroy()
  return edit
}
