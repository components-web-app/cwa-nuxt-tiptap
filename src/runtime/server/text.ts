// Reads and writes a text's HTML on the server, with the browser editor's own schema and code.
import { Window } from 'happy-dom'
import { createDocument, getHTMLFromFragment, getSchema } from '@tiptap/core'
import type * as Y from 'yjs'
import { yXmlFragmentToProseMirrorRootNode } from '@tiptap/y-tiptap'
import { FIELD, htmlEdit, seedUpdate } from '../tiptap/y-seed'
import { parseOptions, textExtensions } from '../tiptap/extensions'
import { mergeConfigs } from '../tiptap/config'
import type { CwaTipTapConfig } from '../tiptap/config'

type Html = string | null | undefined

const dom = new Window({ settings: { disableJavaScriptEvaluation: true, disableCSSFileLoading: true, disableJavaScriptFileLoading: true } as never })

function withDom<T>(read: () => T): T {
  const scope = globalThis as Record<string, unknown>
  const before = { window: Object.getOwnPropertyDescriptor(scope, 'window'), document: Object.getOwnPropertyDescriptor(scope, 'document') }
  Object.defineProperty(scope, 'window', { value: dom, configurable: true, writable: true })
  Object.defineProperty(scope, 'document', { value: dom.document, configurable: true, writable: true })
  try {
    return read()
  }
  finally {
    for (const name of ['window', 'document'] as const) {
      const descriptor = before[name]
      descriptor ? Object.defineProperty(scope, name, descriptor) : delete scope[name]
    }
  }
}

function numberFrom(text: string) {
  let hash = 0x811C9DC5
  for (const char of text) {
    hash = Math.imul(hash ^ char.charCodeAt(0), 0x01000193) >>> 0
  }
  return hash || 1
}

export function createTexts(configs: CwaTipTapConfig[]) {
  const site = mergeConfigs(configs)
  const schema = getSchema([...textExtensions(false), ...site.extensions])

  function toHtml(doc: Y.Doc) {
    return withDom(() => {
      const node = yXmlFragmentToProseMirrorRootNode(doc.getXmlFragment(FIELD), schema)
      const empty = node.childCount === 1 && node.firstChild!.isTextblock && !node.firstChild!.childCount && node.firstChild!.type === schema.topNodeType.contentMatch.defaultType
      return empty || !node.childCount ? null : site.toStoredHtml(getHTMLFromFragment(node.content, schema))
    })
  }

  return {
    toHtml,
    seed: (html: Html) => withDom(() => seedUpdate(html, schema, undefined, parseOptions)),
    shows: (doc: Y.Doc, html: Html) => withDom(() => yXmlFragmentToProseMirrorRootNode(doc.getXmlFragment(FIELD), schema).eq(createDocument(html || '', schema, parseOptions))),
    // Two servers taking in the same outside change must make the very same edit, or its words appear twice.
    edit: (base: Uint8Array, html: Html) => withDom(() => htmlEdit(base, html, schema, parseOptions, numberFrom(`${html}|${base.join()}`))),
    hash: (html: Html) => withDom(() => numberFrom(getHTMLFromFragment(createDocument(html || '', schema, parseOptions).content, schema)).toString(36)),
  }
}

export type Texts = ReturnType<typeof createTexts>
