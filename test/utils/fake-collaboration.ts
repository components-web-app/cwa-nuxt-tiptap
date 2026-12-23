// A stand-in for the site's Hocuspocus server and each tab's providers, for editor specs that need no real socket.
import * as Y from 'yjs'
import { Awareness } from 'y-protocols/awareness'
import { createDocument, getSchema } from '@tiptap/core'
import { parseOptions, textExtensions } from '../../src/runtime/tiptap/extensions'
import { FIELD, seedUpdate } from '../../src/runtime/server/text/y-document'

type Listener = (payload: any) => void

export interface FakeProvider {
  name: string
  document: Y.Doc
  awareness: Awareness
  synced: boolean
  stateless: string[]
  on: (event: string, listener: Listener) => void
  off: (event: string, listener: Listener) => void
  emit: (event: string, payload?: any) => void
  sendStateless: (payload: string) => void
  destroy: () => void
}

const schema = getSchema(textExtensions(true))

export function answerFlush(provider: FakeProvider, payload: string, answer: object) {
  const id = payload.startsWith('{') ? (JSON.parse(payload) as { flush?: string }).flush : undefined
  id && provider.emit('stateless', { payload: JSON.stringify({ flushed: id, ...answer }) })
  return !!id
}

const savedAsIs = (provider: FakeProvider, payload: string) => answerFlush(provider, payload, { saved: { '@id': provider.name.replace(/#.*/, '') } })

export function createFakeCollaboration() {
  const texts = new Map<string, { doc: Y.Doc, clients: Set<FakeProvider> }>()
  const tabs = new Map<string, Map<string, { provider: FakeProvider, holders: number }>>()
  const held: string[] = []
  const seeds: Record<string, string | null> = {}
  const latency = { ms: 0 }
  const answer: { stateless: (provider: FakeProvider, payload: string) => unknown } = { stateless: savedAsIs }
  let tab = 'me'

  function text(name: string) {
    let found = texts.get(name)
    if (!found) {
      const doc = new Y.Doc()
      const html = seeds[name] ?? null
      Y.applyUpdate(doc, seedUpdate(html, createDocument(html || '', schema, parseOptions)))
      const clients = new Set<FakeProvider>()
      doc.on('update', (update: Uint8Array, origin: unknown) => clients.forEach(client => client !== origin && client.synced && Y.applyUpdate(client.document, update, client)))
      found = { doc, clients }
      texts.set(name, found)
    }
    return found
  }

  function provide(name: string): FakeProvider {
    const listeners = new Map<string, Set<Listener>>()
    const document = new Y.Doc()
    const provider: FakeProvider = {
      name,
      document,
      awareness: new Awareness(document),
      synced: false,
      stateless: [],
      on: (event, listener) => listeners.set(event, (listeners.get(event) ?? new Set()).add(listener)),
      off: (event, listener) => listeners.get(event)?.delete(listener),
      emit: (event, payload) => listeners.get(event)?.forEach(listener => listener(payload)),
      sendStateless(payload) {
        provider.stateless.push(payload)
        answer.stateless(provider, payload)
      },
      destroy() {
        text(name).clients.delete(provider)
        provider.awareness.destroy()
      },
    }
    const shared = text(name)
    shared.clients.add(provider)
    document.on('update', (update: Uint8Array, origin: unknown) => origin !== provider && Y.applyUpdate(shared.doc, update, provider))
    setTimeout(() => {
      if (!shared.clients.has(provider)) {
        return
      }
      Y.applyUpdate(document, Y.encodeStateAsUpdate(shared.doc), provider)
      Y.applyUpdate(shared.doc, Y.encodeStateAsUpdate(document), provider)
      provider.synced = true
      provider.emit('synced', { state: true })
    }, latency.ms)
    return provider
  }

  function holdSharedText(name: string) {
    const ofTab = tabs.get(tab) ?? new Map()
    tabs.set(tab, ofTab)
    let one = ofTab.get(name)
    if (!one) {
      one = { provider: provide(name), holders: 0 }
      ofTab.set(name, one)
      held.push(name)
    }
    one.holders++
    const kept = one
    let released = false
    return {
      provider: kept.provider,
      release() {
        if (released) {
          return
        }
        released = true
        if (--kept.holders === 0 && ofTab.get(name) === kept) {
          ofTab.delete(name)
          kept.provider.destroy()
          kept.provider.document.destroy()
        }
      },
    }
  }

  return {
    holdSharedText,
    held,
    seeds,
    latency,
    answer,
    inTab: (name: string) => {
      tab = name
    },
    serverText: (name: string) => texts.get(name)?.doc.getXmlFragment(FIELD).toString(),
    serverDoc: (name: string) => text(name).doc,
    providers: (name: string) => [...(texts.get(name)?.clients ?? [])],
    typeElsewhere(name: string, words: string) {
      const paragraph = text(name).doc.getXmlFragment(FIELD).get(0) as Y.XmlElement
      ;(paragraph.get(0) as Y.XmlText).insert(0, words)
    },
    closeTab() {
      tabs.get(tab)?.forEach(({ provider }) => {
        provider.destroy()
        provider.document.destroy()
      })
      tabs.delete(tab)
    },
    open: () => [...tabs.values()].flatMap(ofTab => [...ofTab.keys()]),
    reset() {
      texts.clear()
      tabs.clear()
      held.length = 0
      Object.keys(seeds).forEach(key => delete seeds[key])
      latency.ms = 0
      answer.stateless = savedAsIs
      tab = 'me'
    },
  }
}

export const fakeCollaboration = createFakeCollaboration()
