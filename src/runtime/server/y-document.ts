// Turns stored HTML into a field's Yjs document, the same way on every server, and changes to it into edits of that document.
import * as Y from 'yjs'
import type { Node } from '@tiptap/pm/model'
import type { Transform } from '@tiptap/pm/transform'
import { textHunks } from './merge'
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

function textsOf(type: Y.XmlFragment | Y.XmlElement, node: Node, start: number, found: { text: Y.XmlText, pos: number }[] = []) {
  const children = type.toArray()
  if (node.isTextblock) {
    children.length === 1 && children[0] instanceof Y.XmlText && node.content.size === children[0].length && found.push({ text: children[0], pos: start - 1 })
  }
  else if (children.length === node.childCount) {
    node.forEach((child, offset, index) => children[index] instanceof Y.XmlElement && textsOf(children[index], child, start + offset + 1, found))
  }
  return found
}

export function writeMerged(doc: Y.Doc, current: Node, { doc: merged, mapping }: Transform) {
  const fragment = doc.getXmlFragment(FIELD)
  for (const { text, pos } of textsOf(fragment, current, 0)) {
    const at = mapping.mapResult(pos, 1)
    const block = merged.nodeAt(at.pos)
    if (!at.deleted && block?.isTextblock && block.type === current.nodeAt(pos)!.type) {
      for (const hunk of textHunks(current.nodeAt(pos)!.textContent, block.textContent).reverse()) {
        hunk.text && text.insert(hunk.from, hunk.text)
        hunk.to > hunk.from && text.delete(hunk.from + hunk.text.length, hunk.to - hunk.from)
      }
    }
  }
  updateYFragment(doc, fragment, merged, { mapping: new Map(), isOMark: new Map() })
}
