// Keeps the class and title the API stored on a text's StarterKit blocks and marks, and never takes them, or a link's, from a paste.
import { Extension } from '@tiptap/core'
import { Fragment, Slice } from '@tiptap/pm/model'
import type { Attrs, Mark, Node } from '@tiptap/pm/model'
import { Plugin } from '@tiptap/pm/state'
import type { EditorView } from '@tiptap/pm/view'

const KEPT = ['class', 'title'] as const
const TYPES = ['paragraph', 'heading', 'blockquote', 'codeBlock', 'bulletList', 'orderedList', 'listItem', 'horizontalRule', 'bold', 'italic', 'strike', 'code', 'underline']
const PASTED = [...TYPES, 'link']

export const asWritten = (name: string) => (element: HTMLElement) => element.getAttribute(name)

function storedAttribute(name: string) {
  return { default: null, keepOnSplit: false, parseHTML: asWritten(name) }
}

function withoutKept(type: string, attrs: Attrs) {
  if (!PASTED.includes(type)) {
    return attrs
  }
  const rest = { ...attrs }
  KEPT.forEach(name => delete rest[name])
  return rest
}

function unkeptMark(mark: Mark) {
  return mark.type.create(withoutKept(mark.type.name, mark.attrs))
}

function unkeptNode(node: Node): Node {
  const marks = node.marks.map(unkeptMark)
  return node.isText ? node.mark(marks) : node.type.create(withoutKept(node.type.name, node.attrs), unkept(node.content), marks)
}

function unkept(fragment: Fragment) {
  const nodes: Node[] = []
  fragment.forEach(node => nodes.push(unkeptNode(node)))
  return Fragment.from(nodes)
}

function pasted(slice: Slice, view: EditorView) {
  return slice === view.dragging?.slice ? slice : new Slice(unkept(slice.content), slice.openStart, slice.openEnd)
}

export const ClassAndTitle = Extension.create({
  name: 'classAndTitle',
  addGlobalAttributes() {
    return [{
      types: TYPES,
      attributes: { class: storedAttribute('class'), title: storedAttribute('title') },
    }]
  },
  addProseMirrorPlugins() {
    return [new Plugin({ props: { transformPasted: pasted } })]
  },
})
