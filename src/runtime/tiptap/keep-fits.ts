// Tells whether a shared text still reads whole through the editor's schema, read on a throwaway copy so the reading changes nothing.
import type { Schema } from '@tiptap/pm/model'
import { yXmlFragmentToProseMirrorRootNode } from '@tiptap/y-tiptap'
import * as Y from 'yjs'
import { copyOf } from '../co-editing/copy'
import type { Fits } from '../co-editing/keep-onto'

const FRAGMENT = 'default'

export function fitsWith(schema: Schema): Fits {
  return (doc) => {
    const copy = copyOf(doc)
    const before = Y.snapshot(copy)
    try {
      yXmlFragmentToProseMirrorRootNode(copy.getXmlFragment(FRAGMENT), schema).check()
      return Y.equalSnapshots(before, Y.snapshot(copy))
    }
    catch {
      return false
    }
    finally {
      copy.destroy()
    }
  }
}
