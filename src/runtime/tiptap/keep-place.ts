// Puts a shared text's words into a copy of it as that copy's own typing: read through the editor's schema and written by y-prosemirror, so only what the copy lacks of them goes in.
import type { Schema } from '@tiptap/pm/model'
import { updateYFragment, yXmlFragmentToProseMirrorRootNode } from '@tiptap/y-tiptap'
import type { Place } from '../co-editing/keep-onto'

const FRAGMENT = 'default'

export function placeWith(schema: Schema): Place {
  return (into, words) => {
    const node = yXmlFragmentToProseMirrorRootNode(words.getXmlFragment(FRAGMENT), schema)
    into.transact(() => updateYFragment(into, into.getXmlFragment(FRAGMENT), node, { mapping: new Map(), isOMark: new Map() }))
  }
}
