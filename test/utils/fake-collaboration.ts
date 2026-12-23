// A stand-in for the site's Hocuspocus server and the providers each tab's real socket code makes, for editor specs that need no real socket.
import * as Y from 'yjs'
import { Awareness } from 'y-protocols/awareness'
import { createDocument, getSchema } from '@tiptap/core'
import { parseOptions, textExtensions } from '../../src/runtime/tiptap/extensions'
import { FIELD, seedUpdate } from '../../src/runtime/server/text/y-document'
import { STORED } from '../../src/runtime/co-editing/stored'
import type { createTab } from '../../src/runtime/co-editing/socket'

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
  attach: () => void
  destroy: () => void
}

type Tab = ReturnType<typeof createTab>

const schema = getSchema(textExtensions(true))

export function answerFlush(provider: FakeProvider, payload: string, answer: object) {
  const id = payload.startsWith('{') ? (JSON.parse(payload) as { flush?: string }).flush : undefined
  id && provider.emit('stateless', { payload: JSON.stringify({ flushed: id, ...answer }) })
  return !!id
}

export function createFakeCollaboration() {
  const texts = new Map<string, { doc: Y.Doc, clients: Set<FakeProvider> }>()
  const tabs = new Map<string, Tab>()
  const alive = new Set<FakeProvider>()
  const held: string[] = []
  const seeds: Record<string, string | null> = {}
  const latency = { ms: 0 }
  const savedAsStored = (provider: FakeProvider, payload: string) => answerFlush(provider, payload, { saved: storedItem(provider.name) })
  const answer: { stateless: (provider: FakeProvider, payload: string) => unknown } = { stateless: savedAsStored }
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

  function storedItem(name: string) {
    const published = name.replace(/#.*/, '')
    const place = [...text(name).doc.getMap<string>(STORED).entries()].find(([key]) => key[0] === '@')
    if (!place) {
      return { '@id': published, 'html': seeds[name] ?? null, '_metadata': { version: 1 } }
    }
    const [kind, version] = place[0].slice(1).split(' ')
    return { '@id': kind === 'l' ? published : kind, 'html': place[1], '_metadata': { version: Number(version) } }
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
        setTimeout(() => alive.has(provider) && answer.stateless(provider, payload), latency.ms)
      },
      attach() {},
      destroy() {
        alive.delete(provider)
        text(name).clients.delete(provider)
        provider.awareness.destroy()
      },
    }
    const shared = text(name)
    shared.clients.add(provider)
    alive.add(provider)
    held.push(name)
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

  const tabNow = (socket: { createTab: () => Tab }) => tabs.get(tab) ?? tabs.set(tab, socket.createTab()).get(tab)!

  const hocuspocus = {
    HocuspocusProviderWebsocket: class {
      destroy() {}
    },
    HocuspocusProvider: function ({ name }: { name: string }) {
      return provide(name.replace(/^[^/]*/, ''))
    },
  }

  return {
    hocuspocus,
    tabbed: <Socket extends { createTab: () => Tab }>(socket: Socket) => ({
      ...socket,
      holdSharedText: (name: string, baseURL: string) => tabNow(socket).holdSharedText(name, baseURL),
      closeTabSocket: () => {
        tabNow(socket).closeTabSocket()
        tabs.delete(tab)
      },
    }),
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
    open: () => [...alive].map(provider => provider.name),
    reset() {
      tabs.forEach(open => open.closeTabSocket())
      tabs.clear()
      texts.clear()
      held.length = 0
      Object.keys(seeds).forEach(key => delete seeds[key])
      latency.ms = 0
      answer.stateless = savedAsStored
      tab = 'me'
    },
  }
}

export const fakeCollaboration = createFakeCollaboration()
