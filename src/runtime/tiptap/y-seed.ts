// Turns stored HTML into the Yjs document, the same way in every window, and HTML changes into edits of it.
import * as Y from 'yjs'
import { createDocument } from '@tiptap/core'
import type { ParseOptions, Schema } from '@tiptap/pm/model'
import { prosemirrorToYXmlFragment, updateYFragment, yXmlFragmentToProseMirrorRootNode } from '@tiptap/y-tiptap'

export const FIELD = 'default'
const SEED_VERSION = 'cwa-yjs-seed:1:'

export function seedClientId(html: string) {
  let hash = 0x811C9DC5
  for (const char of SEED_VERSION + html) {
    hash = Math.imul(hash ^ char.charCodeAt(0), 0x01000193) >>> 0
  }
  return hash || 1
}

export function seedUpdate(html: string | null | undefined, schema: Schema, clientId = seedClientId(html || ''), parseOptions?: ParseOptions) {
  const doc = new Y.Doc()
  doc.clientID = clientId
  prosemirrorToYXmlFragment(createDocument(html || '', schema, parseOptions), doc.getXmlFragment(FIELD))
  return Y.encodeStateAsUpdate(doc)
}

export function htmlEdit(base: Uint8Array, html: string | null | undefined, schema: Schema, parseOptions?: ParseOptions) {
  const fork = new Y.Doc()
  Y.applyUpdate(fork, base)
  const before = Y.encodeStateVector(fork)
  updateYFragment(fork, fork.getXmlFragment(FIELD), createDocument(html || '', schema, parseOptions), { mapping: new Map(), isOMark: new Map() })
  const edit = Y.encodeStateAsUpdate(fork, before)
  fork.destroy()
  return edit
}

export function yjsContent(schema: Schema, parseOptions?: ParseOptions) {
  const words = (html: string | null) => createDocument(html || '', schema, parseOptions).textContent.trim()
  return {
    sameWords: (a: string | null, b: string | null) => words(a) === words(b),
    seed: (html: string | null | undefined) => seedUpdate(html, schema, undefined, parseOptions),
    shows: (doc: Y.Doc, html: string | null | undefined) => yXmlFragmentToProseMirrorRootNode(doc.getXmlFragment(FIELD), schema).eq(createDocument(html || '', schema, parseOptions)),
  }
}
