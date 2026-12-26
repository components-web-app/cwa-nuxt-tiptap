// A stand-in for the site's server as a window sees it: rooms by name, the providers each tab's socket code makes, and a relay that speaks the co-editing messages over each provider's stateless channel, saying go to each start of an action.
import * as Y from 'yjs'
import { Awareness } from 'y-protocols/awareness'
import { createDocument, getSchema } from '@tiptap/core'
import { prosemirrorToYXmlFragment, updateYFragment, yXmlFragmentToProseMirrorRootNode } from '@tiptap/y-tiptap'
import { parseOptions, textExtensions } from '../../src/runtime/tiptap/extensions'
import { decodeMessage, encodeMessage } from '../../src/runtime/co-editing/protocol'
import type { Messages } from '../../src/runtime/co-editing/protocol'
import { FORBIDDEN } from '../../src/runtime/co-editing/shared-text'
import type { createTab } from '../../src/runtime/co-editing/socket'

type Listener = (payload: any) => void
type ToWindow = Messages['toWindow']
type FromWindow = Messages['fromWindow']
type Tab = ReturnType<typeof createTab>

export const FIELD = 'default'
const SEED_CLIENT = 1
const OWNER_CLIENT = 9000
const ELSEWHERE_CLIENT = 7000

export interface FakeProvider {
  name: string
  document: Y.Doc
  awareness: Awareness
  synced: boolean
  unsyncedChanges: number
  readonly hasUnsyncedChanges: boolean
  forceSyncs: number
  joins: number
  isAuthenticated: boolean
  authenticate: () => void
  configuration: { websocketProvider: { status: string } }
  offline: boolean
  stateless: string[]
  on: (event: string, listener: Listener) => void
  off: (event: string, listener: Listener) => void
  emit: (event: string, payload?: any) => void
  sendStateless: (payload: string) => void
  forceSync: () => void
  resume: () => void
  attach: () => void
  destroy: () => void
  destroyed: boolean
}

interface Room { doc: Y.Doc, clients: Set<FakeProvider>, cut: boolean, holding: boolean, joins: (() => void)[], dropping: number }

const schema = getSchema(textExtensions(true))

export function answerFlush(provider: FakeProvider, payload: string, answer: object) {
  let id: string | undefined
  try {
    id = (JSON.parse(payload) as { flush?: string }).flush
  }
  catch {
    id = undefined
  }
  id && provider.emit('stateless', { payload: JSON.stringify({ flushed: id, ...answer }) })
  return !!id
}

export function textOf(doc: Y.Doc) {
  const node = yXmlFragmentToProseMirrorRootNode(doc.getXmlFragment(FIELD), schema)
  return node.textBetween(0, node.content.size, ' ')
}

function goesAhead(provider: FakeProvider, message: FromWindow) {
  message.type === 'start' && queueMicrotask(() => provider.emit('stateless', { payload: encodeMessage('toWindow', { type: 'go', opId: message.opId }) }))
}

export function createFakeRelay() {
  const rooms = new Map<string, Room>()
  const tabs = new Map<string, Tab>()
  const seeds: Record<string, string | null> = {}
  const latency = { ms: 0 }
  const socket = { status: 'connected' }
  const heard: { room: string, provider: FakeProvider, message: FromWindow }[] = []
  const held: string[] = []
  const storedItem = (name: string) => ({ '@id': name.replace(/#.*/, ''), 'html': seeds[name] ?? null, '_metadata': { version: 1 } })
  const answer: { stateless: (provider: FakeProvider, payload: string) => unknown, window: (provider: FakeProvider, message: FromWindow) => void } = {
    stateless: (provider, payload) => answerFlush(provider, payload, { saved: storedItem(provider.name) }),
    window: goesAhead,
  }
  let tab = 'me'
  const later = (job: () => void) => latency.ms ? setTimeout(job, latency.ms) : queueMicrotask(job)

  function seedDoc(html: string | null | undefined) {
    const doc = new Y.Doc()
    doc.clientID = SEED_CLIENT
    prosemirrorToYXmlFragment(createDocument(html || '', schema, parseOptions), doc.getXmlFragment(FIELD))
    return doc
  }

  function room(name: string) {
    let found = rooms.get(name)
    if (!found) {
      const doc = seedDoc(seeds[name])
      found = { doc, clients: new Set(), cut: false, holding: false, joins: [], dropping: 0 }
      const made = found
      doc.on('update', (update: Uint8Array, origin: unknown) => made.clients.forEach(client => client !== origin && client.synced && Y.applyUpdate(client.document, update, client)))
      rooms.set(name, found)
    }
    return found
  }

  function provide(name: string): FakeProvider {
    const listeners = new Map<string, Set<Listener>>()
    const outbox: (() => void)[] = []
    const document = new Y.Doc()
    let draining = false
    const drain = () => {
      draining = false
      while (!provider.offline && !provider.destroyed && outbox.length) {
        outbox.shift()!()
      }
    }
    const send = (job: () => void) => {
      outbox.push(job)
      if (!latency.ms && !draining) {
        return drain()
      }
      draining || later(drain)
      draining = true
    }
    const provider: FakeProvider = {
      name,
      document,
      awareness: new Awareness(document),
      synced: false,
      unsyncedChanges: 0,
      get hasUnsyncedChanges() {
        return provider.unsyncedChanges > 0
      },
      forceSyncs: 0,
      joins: 0,
      isAuthenticated: false,
      authenticate: () => provider.isAuthenticated || asked(),
      configuration: { websocketProvider: socket },
      offline: false,
      stateless: [],
      destroyed: false,
      on: (event, listener) => listeners.set(event, (listeners.get(event) ?? new Set()).add(listener)),
      off: (event, listener) => listeners.get(event)?.delete(listener),
      emit: (event, payload) => [...listeners.get(event) ?? []].forEach(listener => listener(payload)),
      sendStateless(payload) {
        provider.stateless.push(payload)
        send(() => {
          const message = decodeMessage('fromWindow', payload)
          if (message) {
            heard.push({ room: name, provider, message })
            answer.window(provider, message)
            return
          }
          answer.stateless(provider, payload)
        })
      },
      forceSync() {
        provider.forceSyncs++
      },
      resume() {
        provider.offline = false
        draining || later(drain)
        draining = true
      },
      attach() {},
      destroy() {
        provider.destroyed = true
        room(name).clients.delete(provider)
        provider.awareness.destroy()
      },
    }
    const shared = room(name)
    shared.clients.add(provider)
    held.push(name)
    document.on('update', (update: Uint8Array, origin: unknown) => {
      if (origin === provider) {
        return
      }
      provider.unsyncedChanges++
      provider.emit('unsyncedChanges', { number: provider.unsyncedChanges })
      send(() => {
        const into = room(name)
        into.cut || Y.applyUpdate(into.doc, update, provider)
        provider.unsyncedChanges--
        provider.emit('unsyncedChanges', { number: provider.unsyncedChanges })
      })
    })
    const join = () => {
      if (!shared.clients.has(provider)) {
        return
      }
      Y.applyUpdate(document, Y.encodeStateAsUpdate(shared.doc), provider)
      Y.applyUpdate(shared.doc, Y.encodeStateAsUpdate(document), provider)
      provider.isAuthenticated = true
      provider.synced = true
      provider.emit('synced', { state: true })
    }
    const asked = () => {
      provider.joins++
      if (shared.dropping > 0) {
        shared.dropping--
        return
      }
      later(() => shared.holding ? shared.joins.push(join) : join())
    }
    asked()
    return provider
  }

  const tell = (name: string, message: ToWindow, only?: FakeProvider) => {
    const payload = encodeMessage('toWindow', message)
    ;[...room(name).clients].filter(client => !only || client === only).forEach(client => client.emit('stateless', { payload }))
  }

  const tabNow = (socket: { createTab: () => Tab }) => tabs.get(tab) ?? tabs.set(tab, socket.createTab()).get(tab)!

  return {
    hocuspocus: {
      WebSocketStatus: { Connected: 'connected', Disconnected: 'disconnected' },
      HocuspocusProviderWebsocket: class {
        status = 'connected'
        configuration = { providerMap: new Map() }
        destroy() {}
      },
      HocuspocusProvider: function ({ name }: { name: string }) {
        return provide(name.replace(/^[^/]*/, ''))
      },
    },
    tabbed: <Socket extends { createTab: () => Tab }>(socket: Socket) => ({
      ...socket,
      holdSharedText: (name: string, baseURL: string) => tabNow(socket).holdSharedText(name, baseURL),
      epochOf: (text: string) => tabNow(socket).epochOf(text),
      noteEpoch: (text: string, epoch: number) => tabNow(socket).noteEpoch(text, epoch),
      knownTexts: () => tabNow(socket).knownTexts(),
      holdSynced: (text: string) => tabNow(socket).holdSynced(text),
      closeTabSocket: () => {
        tabNow(socket).closeTabSocket()
        tabs.delete(tab)
      },
    }),
    seeds,
    latency,
    socket,
    answer,
    held,
    heard: (name?: string) => heard.filter(entry => !name || entry.room === name).map(entry => entry.message),
    heardFrom: (provider: FakeProvider) => heard.filter(entry => entry.provider === provider).map(entry => entry.message),
    inTab: (name: string) => {
      tab = name
    },
    providers: (name: string) => [...(rooms.get(name)?.clients ?? [])],
    open: () => [...rooms].flatMap(([name, { clients }]) => [...clients].map(() => name)),
    roomDoc: (name: string) => room(name).doc,
    serverDoc: (name: string) => room(name).doc,
    serverText: (name: string) => rooms.get(name)?.doc.getXmlFragment(FIELD).toString(),
    text: (name: string) => textOf(room(name).doc),
    save: (name: string) => Y.encodeSnapshot(Y.snapshot(room(name).doc)),
    seedRoom(name: string, from: string, html?: string) {
      const doc = new Y.Doc()
      doc.clientID = OWNER_CLIENT
      Y.applyUpdate(doc, Y.encodeStateAsUpdate(room(from).doc))
      html !== undefined && doc.transact(() => updateYFragment(doc, doc.getXmlFragment(FIELD), createDocument(html, schema, parseOptions), { mapping: new Map(), isOMark: new Map() }))
      Y.applyUpdate(room(name).doc, Y.encodeStateAsUpdate(doc))
    },
    typeElsewhere(name: string, words: string, at = 0) {
      const doc = new Y.Doc()
      doc.clientID = ELSEWHERE_CLIENT + rooms.size
      Y.applyUpdate(doc, Y.encodeStateAsUpdate(room(name).doc))
      const paragraph = doc.getXmlFragment(FIELD).get(0) as Y.XmlElement
      ;(paragraph.get(0) as Y.XmlText).insert(at, words)
      Y.applyUpdate(room(name).doc, Y.encodeStateAsUpdate(doc, Y.encodeStateVector(room(name).doc)))
    },
    moveText(from: string, to: string, opId = 'op-handoff') {
      Y.applyUpdate(room(to).doc, Y.encodeStateAsUpdate(room(from).doc))
      const [, iri, epoch] = /^(.*)#[^@]*@(\d+)$/.exec(to)!
      tell(from, { type: 'unlock', opId, epoch: Number(epoch), base: Y.encodeSnapshot(Y.snapshot(room(from).doc)), name: iri! })
    },
    endText: (name: string) => tell(name, { type: 'ended', name: name.replace(/#.*/, '') }),
    cut(name: string) {
      room(name).cut = true
    },
    holdJoins(name: string) {
      room(name).holding = true
    },
    dropJoins(name: string, count: number) {
      room(name).dropping = count
    },
    releaseJoins(name: string) {
      const shared = room(name)
      shared.holding = false
      shared.joins.splice(0).forEach(join => join())
    },
    lock: (name: string, opId = 'op-1', until = Date.now() + 5000) => tell(name, { type: 'lock', opId, until }),
    unlock: (name: string, message: Omit<Extract<ToWindow, { type: 'unlock' }>, 'type'>, only?: FakeProvider) => tell(name, { type: 'unlock', ...message }, only),
    moved: (name: string, epoch: number, to?: string) => tell(name, { type: 'moved', epoch, ...to && { name: to } }),
    ended: (name: string, to: string) => tell(name, { type: 'ended', name: to }),
    go: (name: string, opId: string) => tell(name, { type: 'go', opId }),
    fail: (name: string, opId: string, reason = 'refused') => tell(name, { type: 'fail', opId, reason }),
    raw: (name: string, payload: string) => [...room(name).clients].forEach(client => client.emit('stateless', { payload })),
    refuse(name: string) {
      ;[...room(name).clients].forEach(client => client.emit('close', { event: { code: FORBIDDEN, reason: 'Forbidden' } }))
    },
    reset() {
      tabs.forEach(open => open.closeTabSocket())
      tabs.clear()
      rooms.forEach(({ doc }) => doc.destroy())
      rooms.clear()
      heard.length = 0
      held.length = 0
      Object.keys(seeds).forEach(key => delete seeds[key])
      latency.ms = 0
      socket.status = 'connected'
      answer.stateless = (provider, payload) => answerFlush(provider, payload, { saved: storedItem(provider.name) })
      answer.window = goesAhead
      tab = 'me'
    },
  }
}

export const fakeRelay = createFakeRelay()
