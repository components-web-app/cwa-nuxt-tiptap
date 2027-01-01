// A stand-in for the site's server as a text's session sees it: the editor IDs it issues, 53 bits wide, to the person the page's cookie names, or refuses or fails to, Hocuspocus 4's tab socket and session-aware providers, emitting their events in the real order, and rooms with real Yjs documents, keeping what is deleted as the site's rooms do, that refuse a join with a reason when told, at once or after a while, relay typing to every synced session, the one it came from included, as Hocuspocus does, close a join as unapplied when its sync or an update brings items under an editor ID its last token doesn't name with a grant issued to the person its cookie named at that join, for that text and gen, refuse a Keep mine whose own update holds items under an editor ID that token doesn't name, as the relay does, drop a gone session's messages, answer `hello` and flushes, and speak the window messages.
import * as Y from 'yjs'
import { Awareness } from 'y-protocols/awareness'
import { decodeMessage, encodeMessage } from '../../src/runtime/co-editing/protocol'
import type { DeletedAt, Messages, OpRan } from '../../src/runtime/co-editing/protocol'
import { minus } from '../../src/runtime/co-editing/delete-sets'
import { parseRoom } from '../../src/runtime/co-editing/room-name'
import { UNAPPLIED_REASON } from '../../src/runtime/co-editing/shared-text'
import { D, P, peer, saveOf } from './y-peers'
import type { Peer } from './y-peers'

const EMPTY_SNAPSHOT = Y.encodeSnapshot(Y.emptySnapshot)

type Listener = (...args: any[]) => void
type ToWindow = Messages['toWindow']
type FromWindow = Messages['fromWindow']
type Hello = Extract<ToWindow, { type: 'hello' }>

export const ANN = '/_/users/ann'
export const BOB = '/_/users/bob'

class Emitter {
  listeners = new Map<string, Listener[]>()
  on(event: string, listener: Listener) {
    this.listeners.set(event, [...this.listeners.get(event) ?? [], listener])
    return this
  }

  off(event: string, listener?: Listener) {
    this.listeners.set(event, listener ? (this.listeners.get(event) ?? []).filter(one => one !== listener) : [])
    return this
  }

  emit(event: string, ...args: unknown[]) {
    ;[...this.listeners.get(event) ?? []].forEach(listener => listener(...args))
  }
}

export interface Room { name: string, owner: Peer, sessions: Set<FakeProvider> }

export interface FakeProvider extends Emitter {
  name: string
  sessionId: string
  document: Y.Doc
  awareness: Awareness
  sessionAwareness: boolean
  synced: boolean
  isAuthenticated: boolean
  destroyed: boolean
  attached: boolean
  stateless: string[]
  joins: number
  joining: boolean
  socket: FakeSocket
  configuration: { websocketProvider: FakeSocket }
  tokens: string[]
  users: string[]
  sendStateless: (payload: string) => void
  forceSync: () => void
  authenticate: () => void
  attach: () => void
  destroy: () => void
}

export interface FakeSocket extends Emitter {
  status: 'connected' | 'disconnected'
  url: string
  queue: (() => void)[]
  destroyed: boolean
  configuration: { providerMap: Map<string, FakeProvider> }
  drop: () => void
  back: () => void
  destroy: () => void
}

interface ProviderConfiguration { websocketProvider: FakeSocket, name: string, document: Y.Doc, sessionAwareness?: boolean, token?: () => string }

export function createSessionServer() {
  const rooms = new Map<string, Room>()
  const sockets: FakeSocket[] = []
  const providers: FakeProvider[] = []
  const heard: { room: string, provider: FakeProvider, message: FromWindow }[] = []
  const held = new Map<FakeProvider, (() => void)[]>()
  const state = { term: 1, ops: 0, running: undefined as { ops: number, until: number } | undefined, gen: 0, notice: undefined as string | undefined, noticeOp: undefined as string | undefined, deletes: [] as DeletedAt[], ran: [] as OpRan[], lost: 0, base: undefined as Uint8Array | undefined }
  function helloOf(room: Room, after = 0): Hello {
    const ops = state.running && Date.now() < state.running.until ? state.running.ops - 1 : state.ops
    const deletes = state.deletes.filter(one => one.ops <= ops)
    const ran = state.ran.filter(one => one.ops <= ops && one.ops > after)
    return { type: 'hello', gen: state.gen, ops, base: state.base ?? saveOf(room.owner.doc), ...(state.notice && { notice: state.notice }), ...(state.noticeOp && { noticeOp: state.noticeOp }), ...(deletes.length > 0 && { deletes }), ...(ran.length > 0 && { ran }) }
  }
  const answer: { hello: (room: Room, after?: number) => Hello | undefined, flush: (provider: FakeProvider, id: string) => object | undefined, holdJoins: boolean, dropJoins: number, deny: string[], takes: number } = {
    hello: helloOf,
    flush: (_, id) => ({ flushed: id, saved: { '@id': '/component/1', '_metadata': { version: 2 } } }),
    holdJoins: false,
    dropJoins: 0,
    deny: [],
    takes: 0,
  }
  const waitingJoins: (() => void)[] = []
  let clients = 7000
  const asks: { text?: string, gen?: number, credentials?: string }[] = []
  const granted = new Map<string, string>()
  const issuing = { answers: [] as (number | 'unreachable')[], next: 2 ** 53 - 10_000, hold: false, held: [] as (() => void)[], user: ANN, takes: 0 }

  async function fetch(_url: string, init?: { body?: string, credentials?: string }) {
    const { text, gen } = JSON.parse(init?.body ?? '{}') as { text?: string, gen?: number }
    asks.push({ text, gen, credentials: init?.credentials })
    issuing.hold && await new Promise<void>(resolve => issuing.held.push(resolve))
    issuing.takes && await new Promise(resolve => setTimeout(resolve, issuing.takes))
    const status = issuing.answers.shift() ?? 200
    if (status === 'unreachable') {
      throw new TypeError('Failed to fetch')
    }
    const clientId = issuing.next++
    const grant = `1800000000000.g${clientId}`
    status === 200 && granted.set(`${clientId}.${grant}`, `${issuing.user} ${text}@${gen}`)
    return { ok: status === 200, status, json: async () => status === 200 ? { clientId, grant, user: issuing.user } : {} }
  }

  function room(name: string) {
    let found = rooms.get(name)
    if (!found) {
      const owner = peer(1, undefined, new Y.Doc({ gc: false }))
      owner.set(D(P('Hello')), 'seed')
      found = { name, owner, sessions: new Set() }
      const made = found
      owner.doc.on('update', (update: Uint8Array) => made.sessions.forEach(session => session.synced && toWindow(session, () => Y.applyUpdate(session.document, update, session))))
      rooms.set(name, found)
    }
    return found
  }

  function closeSession(session: FakeProvider, reason: string) {
    room(session.name).sessions.delete(session)
    session.synced = false
    session.emit('close', { event: { code: 1000, reason } })
  }

  function namedBy(provider: FakeProvider) {
    const parsed = parseRoom(provider.name)
    const scope = parsed && `${provider.users.at(-1)} ${parsed.iri}#${parsed.field}@${parsed.gen}`
    const verified = (provider.tokens.at(-1) ?? '').split(',').filter(pair => granted.get(pair) === scope)
    return new Set(verified.map(pair => Number(pair.split('.')[0])))
  }

  function unnamedIn(provider: FakeProvider, update: Uint8Array) {
    const named = namedBy(provider)
    const reach = room(provider.name).owner.doc.store
    return Y.decodeUpdate(update).structs.some(struct => !(struct instanceof Y.Skip) && struct.id.clock + struct.length > Y.getState(reach, struct.id.client) && !named.has(struct.id.client))
  }

  function fromProvider(provider: FakeProvider, update: Uint8Array) {
    unnamedIn(provider, update) ? closeSession(provider, UNAPPLIED_REASON) : Y.applyUpdate(room(provider.name).owner.doc, update, provider)
  }

  function toWindow(session: FakeProvider, job: () => void) {
    const waiting = held.get(session)
    waiting ? waiting.push(job) : job()
  }

  function arrive(provider: FakeProvider, job: () => void) {
    const send = () => {
      if (provider.destroyed || !room(provider.name).sessions.has(provider)) {
        state.lost++
        return
      }
      job()
    }
    provider.socket.status === 'connected' ? queueMicrotask(send) : provider.socket.queue.push(send)
  }

  function makeSocket(url: string): FakeSocket {
    const socket = Object.assign(new Emitter(), {
      status: 'connected' as const,
      url,
      queue: [] as (() => void)[],
      destroyed: false,
      configuration: { providerMap: new Map<string, FakeProvider>() },
      drop() {
        socket.status = 'disconnected'
        socket.emit('status', { status: 'disconnected' })
        socket.emit('disconnect', { event: { code: 1006, reason: '' } })
        socket.emit('close', { event: { code: 1006, reason: '' } })
      },
      back() {
        socket.status = 'connected'
        socket.emit('status', { status: 'connected' })
        socket.emit('connect')
        socket.queue.splice(0).forEach(job => queueMicrotask(job))
        ;[...socket.configuration.providerMap.values()].forEach(provider => provider.authenticate())
      },
      destroy() {
        socket.destroyed = true
      },
    }) as FakeSocket
    sockets.push(socket)
    return socket
  }

  function makeProvider({ websocketProvider, name, document, sessionAwareness, token = () => '' }: ProviderConfiguration): FakeProvider {
    const provider = Object.assign(new Emitter(), {
      name,
      sessionId: Math.random().toString(36).slice(2),
      document,
      awareness: new Awareness(document),
      sessionAwareness: !!sessionAwareness,
      synced: false,
      isAuthenticated: false,
      destroyed: false,
      attached: false,
      stateless: [] as string[],
      joins: 0,
      joining: false,
      socket: websocketProvider,
      configuration: { websocketProvider },
      tokens: [] as string[],
      users: [] as string[],
      sendStateless(payload: string) {
        if (!provider.attached) {
          return
        }
        provider.stateless.push(payload)
        arrive(provider, () => fromWindow(provider, payload))
      },
      forceSync() {},
      authenticate() {
        if (provider.destroyed || provider.socket.status !== 'connected' || provider.isAuthenticated || provider.joining) {
          return
        }
        provider.joins++
        provider.joining = true
        provider.tokens.push(token())
        provider.users.push(issuing.user)
        const denied = answer.deny.shift()
        if (denied) {
          const refuse = () => {
            provider.joining = false
            provider.emit('authenticationFailed', { reason: denied })
          }
          answer.takes ? setTimeout(refuse, answer.takes) : queueMicrotask(refuse)
          return
        }
        if (answer.dropJoins > 0) {
          answer.dropJoins--
          provider.joining = false
          return
        }
        queueMicrotask(() => answer.holdJoins ? waitingJoins.push(join) : join())
      },
      attach() {
        provider.attached = true
        websocketProvider.configuration.providerMap.set(`${name}\0${provider.sessionId}`, provider)
        websocketProvider.on('status', forwardStatus)
        websocketProvider.on('disconnect', forwardDisconnect)
        websocketProvider.on('close', forwardClose)
        room(name).sessions.add(provider)
        provider.authenticate()
      },
      destroy() {
        provider.emit('destroy')
        provider.destroyed = true
        provider.attached = false
        document.off('update', onUpdate)
        websocketProvider.off('status', forwardStatus)
        websocketProvider.off('disconnect', forwardDisconnect)
        websocketProvider.off('close', forwardClose)
        websocketProvider.configuration.providerMap.delete(`${name}\0${provider.sessionId}`)
        room(name).sessions.delete(provider)
        provider.listeners.clear()
        provider.awareness.destroy()
      },
    }) as FakeProvider
    providers.push(provider)
    const forwardStatus = (event: unknown) => provider.emit('status', event)
    const forwardDisconnect = (event: unknown) => provider.emit('disconnect', event)
    const forwardClose = (event: unknown) => {
      provider.synced = false
      provider.isAuthenticated = false
      provider.joining = false
      provider.emit('close', event)
    }
    const onUpdate = (update: Uint8Array, origin: unknown) => origin !== provider && provider.attached && arrive(provider, () => fromProvider(provider, update))
    document.on('update', onUpdate)
    const join = () => {
      provider.joining = false
      const shared = room(name)
      if (provider.destroyed || !shared.sessions.has(provider)) {
        return
      }
      Y.applyUpdate(document, Y.encodeStateAsUpdate(shared.owner.doc), provider)
      const mine = Y.encodeStateAsUpdate(document)
      if (unnamedIn(provider, mine)) {
        closeSession(provider, UNAPPLIED_REASON)
        return
      }
      Y.applyUpdate(shared.owner.doc, mine, provider)
      provider.isAuthenticated = true
      provider.synced = true
      provider.emit('synced', { state: true })
    }
    return provider
  }

  function fromWindow(provider: FakeProvider, payload: string) {
    const message = decodeMessage('fromWindow', payload)
    if (!message) {
      const id = (JSON.parse(payload) as { flush?: string }).flush
      const reply = id && answer.flush(provider, id)
      reply && provider.emit('stateless', { payload: JSON.stringify(reply) })
      return
    }
    heard.push({ room: provider.name, provider, message })
    if (message.type === 'hello') {
      const hello = answer.hello(room(provider.name), message.after)
      hello && tell(provider.name, hello, provider)
    }
  }

  function tell(name: string, message: ToWindow, only?: FakeProvider) {
    const payload = encodeMessage('toWindow', message)
    ;[...room(name).sessions].filter(session => !only || session === only).forEach(session => session.emit('stateless', { payload }))
  }

  function ranAway(name: string, saved: Uint8Array, change = () => {}) {
    const doc = room(name).owner.doc
    const before = Y.snapshot(doc).ds
    change()
    state.ran = [...state.ran.filter(one => one.ops !== state.ops), { ops: state.ops, saved: Y.encodeStateVector(Y.decodeSnapshot(saved).sv), removed: Y.encodeSnapshot(Y.createSnapshot(minus(Y.snapshot(doc).ds, before), new Map())) }]
    state.running = undefined
    state.base = saveOf(doc)
  }

  return {
    fetch,
    asks,
    issuing,
    hocuspocus: {
      WebSocketStatus: { Connected: 'connected', Disconnected: 'disconnected', Connecting: 'connecting' },
      HocuspocusProviderWebsocket: function ({ url }: { url: string }) {
        return makeSocket(url)
      },
      HocuspocusProvider: function (configuration: ProviderConfiguration) {
        return makeProvider(configuration)
      },
    },
    state,
    answer,
    sockets,
    providers,
    socket: () => sockets.at(-1)!,
    room,
    rooms: () => [...rooms.keys()],
    open: () => [...rooms.values()].flatMap(({ name, sessions }) => [...sessions].map(() => name)),
    sessions: (name: string) => [...room(name).sessions],
    text: (name: string) => room(name).owner.text(),
    save: (name: string) => saveOf(room(name).owner.doc),
    set: (name: string, ...paragraphs: string[]) => room(name).owner.set(D(...paragraphs.map(words => words ? P(words) : P())), 'owner'),
    typeElsewhere(name: string, words: string, at = 0) {
      const other = peer(++clients, Y.encodeStateAsUpdate(room(name).owner.doc))
      ;((other.doc.getXmlFragment('default').get(0) as Y.XmlElement).get(0) as Y.XmlText).insert(at, words)
      Y.applyUpdate(room(name).owner.doc, Y.encodeStateAsUpdate(other.doc, Y.encodeStateVector(room(name).owner.doc)), 'elsewhere')
      return other
    },
    heard: (name?: string) => heard.filter(entry => !name || entry.room === name).map(entry => entry.message),
    heardFrom: (provider: FakeProvider) => heard.filter(entry => entry.provider === provider).map(entry => entry.message),
    tell,
    helloOf,
    ranAway,
    opAway(name: string, saved: Uint8Array, change = () => {}) {
      state.ops++
      ranAway(name, saved, change)
    },
    lock(name: string, opId = 'op-1') {
      state.ops++
      state.running = { ops: state.ops, until: Date.now() + 5000 }
      tell(name, { type: 'lock', opId, until: state.running.until })
    },
    unlock(name: string, { opId = 'op-1', saved, notice, changed = true, takeOut = EMPTY_SNAPSHOT, prior, deleted }: { opId?: string, saved: Uint8Array, notice?: string, changed?: boolean, takeOut?: Uint8Array, prior?: Uint8Array, deleted?: boolean }, only?: FakeProvider) {
      const doc = room(name).owner.doc
      const was = Y.decodeSnapshot(prior ?? saveOf(doc)).ds
      state.ran = [...state.ran.filter(one => one.ops !== state.ops), { ops: state.ops, saved: Y.encodeStateVector(Y.decodeSnapshot(saved).sv), removed: Y.encodeSnapshot(Y.createSnapshot(minus(Y.snapshot(doc).ds, was), new Map())) }]
      state.running = undefined
      tell(name, { type: 'unlock', opId, ops: state.ops, changed, sv: Y.encodeStateVector(doc), edit: Y.encodeStateAsUpdate(doc), base: saved, takeOut, prior: prior ?? saveOf(doc), ...(notice && { notice }), ...(deleted && { deleted }) }, only)
    },
    hold(session: FakeProvider) {
      held.set(session, [])
    },
    release(session: FakeProvider) {
      const waiting = held.get(session) ?? []
      held.delete(session)
      waiting.forEach(job => job())
    },
    close: (session: FakeProvider, reason = 'closed') => closeSession(session, reason),
    refuse(session: FakeProvider) {
      room(session.name).sessions.delete(session)
      session.emit('authenticationFailed', { reason: 'permission-denied' })
      session.emit('close', { event: { code: 1000, reason: 'Forbidden' } })
    },
    releaseJoins: () => waitingJoins.splice(0).forEach(join => join()),
    releaseIds() {
      issuing.hold = false
      issuing.held.splice(0).forEach(release => release())
    },
    raw: (session: FakeProvider, payload: string) => session.emit('stateless', { payload }),
  }
}

export type SessionServer = ReturnType<typeof createSessionServer>

let current = createSessionServer()

export function freshServer() {
  current = createSessionServer()
  return current
}

export const issuingFetch = (url: string, init?: { credentials?: string }) => current.fetch(url, init)

export function signIn(user: string) {
  current.issuing.user = user
}

export const hocuspocusDouble = {
  WebSocketStatus: { Connected: 'connected', Disconnected: 'disconnected', Connecting: 'connecting' },
  HocuspocusProviderWebsocket: function (configuration: { url: string }) {
    return current.hocuspocus.HocuspocusProviderWebsocket(configuration)
  },
  HocuspocusProvider: function (configuration: ProviderConfiguration) {
    return current.hocuspocus.HocuspocusProvider(configuration)
  },
}
