// Reads and writes a text's HTML on the server, with the browser editor's own extensions.
import { getSchema } from '@tiptap/core'
import { generateHTML, generateJSON } from '@tiptap/html/server'
import { Node } from '@tiptap/pm/model'
import * as Y from 'yjs'
import { yXmlFragmentToProseMirrorRootNode } from '@tiptap/y-tiptap'
import { FIELD, seedUpdate, writeMerged } from './y-document'
import { mergeDocuments } from './merge'
import { parseOptions, textExtensions } from '../tiptap/extensions'
import { mergeConfigs } from '../tiptap/config'
import type { CwaTipTapConfig } from '../tiptap/config'

type Html = string | null | undefined

export function numberFrom(text: string) {
  let hash = 0x811C9DC5
  for (const char of text) {
    hash = Math.imul(hash ^ char.charCodeAt(0), 0x01000193) >>> 0
  }
  return hash || 1
}

export function createTexts(configs: CwaTipTapConfig[]) {
  const site = mergeConfigs(configs)
  const extensions = [...textExtensions(false), ...site.extensions]
  const schema = getSchema(extensions)
  const parse = (html: Html) => Node.fromJSON(schema, generateJSON(html || '', extensions, parseOptions))
  const read = (doc: Y.Doc) => yXmlFragmentToProseMirrorRootNode(doc.getXmlFragment(FIELD), schema)

  function toHtml(doc: Y.Doc) {
    const node = read(doc)
    const empty = node.childCount === 1 && node.firstChild!.isTextblock && !node.firstChild!.childCount && node.firstChild!.type === schema.topNodeType.contentMatch.defaultType
    return empty || !node.childCount ? null : site.toStoredHtml(generateHTML(node.toJSON(), extensions))
  }

  return {
    schema,
    parse,
    read,
    serialize: (node: Node) => site.toStoredHtml(generateHTML(node.toJSON(), extensions)),
    toHtml,
    seed: (html: Html) => seedUpdate(html, parse(html)),
    shows: (doc: Y.Doc, html: Html) => read(doc).eq(parse(html)),
    outside(doc: Y.Doc, replaced: Html, stored: Html) {
      const current = read(doc)
      const merged = mergeDocuments(parse(replaced), parse(stored), current)
      const fork = new Y.Doc()
      Y.applyUpdate(fork, Y.encodeStateAsUpdate(doc))
      const since = Y.encodeStateVector(fork)
      fork.transact(() => writeMerged(fork, current, merged))
      const edit = Y.encodeStateAsUpdate(fork, since)
      fork.destroy()
      return edit
    },
    hash: (html: Html) => numberFrom(generateHTML(parse(html).toJSON(), extensions)).toString(36),
  }
}

export type Texts = ReturnType<typeof createTexts>
