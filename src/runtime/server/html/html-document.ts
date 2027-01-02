// Turns stored HTML into a shared document and back, with the editor's own extensions.
import * as Y from 'yjs'
import { getSchema } from '@tiptap/core'
import type { Extensions } from '@tiptap/core'
import type { Schema } from '@tiptap/pm/model'
import { Node } from '@tiptap/pm/model'
import { generateHTML, generateJSON } from '@tiptap/html/server'
import { prosemirrorToYXmlFragment, updateYFragment, yXmlFragmentToProseMirrorRootNode } from '@tiptap/y-tiptap'
import { parseOptions, textExtensions } from '../../editor/extensions/extensions'
import { mergeConfigs } from '../../editor/config'
import type { CwaTipTapConfig } from '../../editor/config'

export const FRAGMENT = 'default'

type Html = string | null | undefined

export class HtmlDocument {
  private readonly extensions: Extensions
  private readonly schema: Schema
  private readonly toStoredHtml: (html: string) => string

  constructor(configs: CwaTipTapConfig[]) {
    const site = mergeConfigs(configs)
    this.extensions = [...textExtensions(false), ...site.extensions]
    this.schema = getSchema(this.extensions)
    this.toStoredHtml = site.toStoredHtml
  }

  seed(html: Html) {
    const doc = new Y.Doc()
    doc.clientID = this.seedId(html)
    prosemirrorToYXmlFragment(this.parse(html), doc.getXmlFragment(FRAGMENT))
    return Y.encodeStateAsUpdate(doc)
  }

  toHtml(doc: Y.Doc) {
    const node = yXmlFragmentToProseMirrorRootNode(doc.getXmlFragment(FRAGMENT), this.schema)
    const first = node.firstChild
    const empty = !node.childCount || (node.childCount === 1 && !!first?.isTextblock && !first.childCount && first.type === this.schema.topNodeType.contentMatch.defaultType)
    return empty ? null : this.toStoredHtml(this.write(this.parse(this.write(node))))
  }

  replace(doc: Y.Doc, html: Html, origin: unknown) {
    doc.transact(() => updateYFragment(doc, doc.getXmlFragment(FRAGMENT), this.parse(html), { mapping: new Map(), isOMark: new Map() }), origin)
  }

  same(one: Html, other: Html) {
    return one === other || this.parse(one).eq(this.parse(other))
  }

  hash(html: Html) {
    return this.seedId(this.write(this.parse(html))).toString(36)
  }

  private parse(html: Html) {
    return Node.fromJSON(this.schema, generateJSON(html || '', this.extensions, parseOptions))
  }

  private write(node: Node) {
    return generateHTML(node.toJSON(), this.extensions)
  }

  private seedId(html: Html) {
    let hash = 0x811C9DC5
    for (const char of html || '') {
      hash = Math.imul(hash ^ char.charCodeAt(0), 0x01000193) >>> 0
    }
    return hash || 1
  }
}
