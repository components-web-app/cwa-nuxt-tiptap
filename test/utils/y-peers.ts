// Real Yjs documents edited as ProseMirror documents, for specs of what a window's typing leaves in a room: peers, syncing, a save's snapshot, an owner's seed, a doc's words without their history and the editor's way of putting words into a copy, with this schema.
import * as Y from 'yjs'
import { Schema } from '@tiptap/pm/model'
import type { Node } from '@tiptap/pm/model'
import { prosemirrorToYDoc, updateYFragment, yXmlFragmentToProseMirrorRootNode } from '@tiptap/y-tiptap'
import { placeWith } from '../../src/runtime/tiptap/keep-place'

const FIELD = 'default'

export const schema = new Schema({
  nodes: { doc: { content: 'block+' }, paragraph: { group: 'block', content: 'inline*' }, heading: { group: 'block', content: 'inline*' }, text: { group: 'inline' } },
  marks: { bold: {} },
})

type Inline = string | Node
const inline = (content: Inline[]) => content.map(part => typeof part === 'string' ? schema.text(part) : part)
export const P = (...content: Inline[]) => schema.node('paragraph', null, inline(content))
export const H = (...content: Inline[]) => schema.node('heading', null, inline(content))
export const B = (text: string) => schema.text(text, [schema.mark('bold')])
export const D = (...blocks: Node[]) => schema.node('doc', null, blocks)

export interface Peer { doc: Y.Doc, set: (node: Node, origin?: unknown) => void, text: () => string }

export function peer(clientID?: number, update?: Uint8Array, doc = new Y.Doc()): Peer {
  clientID && (doc.clientID = clientID)
  update && Y.applyUpdate(doc, update, 'sync')
  const fragment = doc.getXmlFragment(FIELD)
  const meta = { mapping: new Map(), isOMark: new Map() }
  return {
    doc,
    set: (node, origin = 'typing') => doc.transact(() => updateYFragment(doc, fragment, node, meta), origin),
    text: () => yXmlFragmentToProseMirrorRootNode(fragment, schema).textBetween(0, yXmlFragmentToProseMirrorRootNode(fragment, schema).content.size, ' '),
  }
}

export function sync(a: Peer, b: Peer) {
  Y.applyUpdate(b.doc, Y.encodeStateAsUpdate(a.doc, Y.encodeStateVector(b.doc)), 'sync')
  Y.applyUpdate(a.doc, Y.encodeStateAsUpdate(b.doc, Y.encodeStateVector(a.doc)), 'sync')
}

export const place = placeWith(schema)

export const saveOf = (doc: Y.Doc) => Y.encodeSnapshot(Y.snapshot(doc))

export const bareOf = (doc: Y.Doc) => prosemirrorToYDoc(yXmlFragmentToProseMirrorRootNode(doc.getXmlFragment(FIELD), schema), FIELD)

export function seed(cut: Uint8Array, node: Node) {
  const scratch = peer(9000, cut)
  scratch.set(node, 'seed')
  return scratch
}
