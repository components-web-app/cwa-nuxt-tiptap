// A stand-in for the site's Hocuspocus server and the providers each tab's real socket code makes, for editor specs that need no real socket.
import * as Y from 'yjs'
import { Awareness } from 'y-protocols/awareness'
import { createDocument, getSchema } from '@tiptap/core'
import { parseOptions, textExtensions } from '../../src/runtime/tiptap/extensions'
import { FIELD, seedUpdate } from '../../src/runtime/server/text/y-document'
import { createRecords, ledgerOf, viewOf } from '../../src/runtime/server/text/records'
import { createServerStates, setMine } from '../../src/runtime/server/text/server-state'
import type { ServerStates } from '../../src/runtime/server/text/server-state'
import type { createTab } from '../../src/runtime/co-editing/socket'
import { ENDED_REASON, MOVED_REASON } from '../../src/runtime/co-editing/shared-text'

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
  const texts = new Map<string, { doc: Y.Doc, records: Y.Doc, states: ServerStates, clients: Set<FakeProvider> }>()
  const tabs = new Map<string, Tab>()
  const alive = new Set<FakeProvider>()
  const held: string[] = []
  const seeds: Record<string, string | null> = {}
  const latency = { ms: 0 }
  const savedAsStored = (provider: FakeProvider, payload: string) => answerFlush(provider, payload, { saved: storedItem(provider.name) })
  const answer: { stateless: (provider: FakeProvider, payload: string) => unknown } = { stateless: savedAsStored }
  let tab = 'me'

  function text(name: string, from?: Y.Doc) {
    let found = texts.get(name)
    if (!found) {
      const doc = new Y.Doc()
      const html = seeds[name] ?? null
      Y.applyUpdate(doc, from ? Y.encodeStateAsUpdate(from) : seedUpdate(html, createDocument(html || '', schema, parseOptions)))
      const clients = new Set<FakeProvider>()
      const records = createRecords()
      const states = createServerStates(records)
      doc.on('update', (update: Uint8Array, origin: unknown) => clients.forEach(client => client !== origin && client.synced && Y.applyUpdate(client.document, update, client)))
      records.on('update', () => clients.forEach(client => client.synced && tell(client)))
      states.on('change', () => clients.forEach(client => client.synced && tell(client)))
      found = { doc, records, states, clients }
      texts.set(name, found)
    }
    return found
  }

  const publishedOf = (name: string) => name.replace(/#.*/, '')

  function tell(provider: FakeProvider) {
    provider.emit('stateless', { payload: JSON.stringify({ records: viewOf(text(provider.name).records, text(provider.name).states) }) })
  }

  function storedItem(name: string) {
    const published = publishedOf(name)
    const { at } = ledgerOf(text(name).records)
    if (!at) {
      return { '@id': published, 'html': seeds[name] ?? null, '_metadata': { version: 1 } }
    }
    return { '@id': at.iri, 'html': at.html, '_metadata': { version: at.version } }
  }

  function provide(name: string, document = new Y.Doc()): FakeProvider {
    const listeners = new Map<string, Set<Listener>>()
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
      tell(provider)
    }, latency.ms)
    return provider
  }

  function closeAll(name: string, message: (client: FakeProvider) => object, reason: string) {
    const clients = [...text(name).clients]
    clients.forEach(client => client.emit('stateless', { payload: JSON.stringify(message(client)) }))
    clients.forEach((client) => {
      text(name).clients.delete(client)
      client.emit('close', { event: { code: 1000, reason } })
    })
  }

  const tabNow = (socket: { createTab: () => Tab }) => tabs.get(tab) ?? tabs.set(tab, socket.createTab()).get(tab)!

  const hocuspocus = {
    WebSocketStatus: { Connected: 'connected', Disconnected: 'disconnected' },
    HocuspocusProviderWebsocket: class {
      status = 'connected'
      configuration = { providerMap: new Map() }
      destroy() {}
    },
    HocuspocusProvider: function ({ name, document }: { name: string, document?: Y.Doc }) {
      return provide(name.replace(/^[^/]*/, ''), document)
    },
  }

  return {
    hocuspocus,
    tabbed: <Socket extends { createTab: () => Tab }>(socket: Socket) => ({
      ...socket,
      holdSharedText: (name: string, baseURL: string, document?: Y.Doc) => tabNow(socket).holdSharedText(name, baseURL, document),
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
    serverRecords: (name: string) => text(name).records,
    serverStates: (name: string) => text(name).states,
    providers: (name: string) => [...(texts.get(name)?.clients ?? [])],
    typeElsewhere(name: string, words: string) {
      const paragraph = text(name).doc.getXmlFragment(FIELD).get(0) as Y.XmlElement
      ;(paragraph.get(0) as Y.XmlText).insert(0, words)
      setMine(text(name).states, { typed: [-1] })
      text(name).clients.forEach(client => client.synced && tell(client))
    },
    open: () => [...alive].map(provider => provider.name),
    startFrom(from: string, to: string) {
      text(to, text(from).doc)
    },
    moveText(from: string, to: string) {
      text(to, text(from).doc)
      closeAll(from, () => ({ moved: publishedOf(to) }), MOVED_REASON)
    },
    endText(name: string, mine: (client: FakeProvider) => string | undefined = () => undefined) {
      closeAll(name, (client) => {
        const html = mine(client)
        return { ended: true, ...html !== undefined && { mine: html } }
      }, ENDED_REASON)
    },
    reset() {
      tabs.forEach(open => open.closeTabSocket())
      tabs.clear()
      texts.forEach(({ records }) => records.destroy())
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
