// A site of servers that co-edit one text through its owner: the fake Redis on a fake clock, the fake API, each server's rooms, watched for changes outside room entry, each owner's opening of its room held when a test asks, relay and owner, and windows that type into the text's one room under their doc's ID and any others they name, closed as unapplied when they send an update that isn't whole or items under any other, keeping what is deleted from their docs as the browser's do.
import { createPrivateKey } from 'node:crypto'
import { personKey } from '../../src/runtime/server/access/access'
import * as Y from 'yjs'
import { roomName, parseRoom } from '../../src/runtime/co-editing/room-name'
import type { TextBlobs } from '../../src/runtime/server/text/state-blob'
import { blobs, decodeBlob, siteBlobs } from './signed-blobs'
import { createTexts } from '../../src/runtime/server/text/text'
import { FIELD } from '../../src/runtime/server/text/y-document'
import { createOwningServer } from '../../src/runtime/server/owner/server'
import type { OwningServer } from '../../src/runtime/server/owner/server'
import type { OwnerHooks } from '../../src/runtime/server/owner/owner'
import type { CloseWhy, RelayHooks } from '../../src/runtime/server/relay/relay'
import type { ApiFetch, ApiRequest, ApiResponse } from '../../src/runtime/server/owner/ports'
import type { DeletedAt, Messages, OpRan } from '../../src/runtime/co-editing/protocol'
import { createFakeRedis } from './fake-redis'
import { createFakeClock, settled } from './fake-clock'
import { bodyOf, createFakeCwaApi, userOf } from './fake-cwa-api'
import { BUNDLE_PRIVATE_KEY } from './contributors-keys'
import type { FakeApiOptions } from './fake-cwa-api'
import { connectionOf, connectWindow, createFakeRooms } from './fake-rooms'

export const SITE = 'example.com'
export const API_URL = 'https://api.example.com'
export const LIVE = '/_api/component/html_contents/1'

export interface Call { server: string, url: string, request: ApiRequest, sent: unknown, response?: ApiResponse, at: number, settled?: boolean }

type Fault = 'lost' | 'hang' | 'lands-late' | number | { delay: number, landsAt?: number, status?: number } | ((call: Call) => ApiResponse | undefined)

type ToWindow = Messages['toWindow']

export type WindowEnd = CloseWhy | 'unapplied'

export interface Window {
  id: string
  inbox: ToWindow[]
  joined: Promise<{ lineage?: number }>
  heard?: (message: ToWindow) => void
  send: (message: Messages['fromWindow']) => void
  cut: boolean
  closed?: WindowEnd
  server: string
  cookie: string
  room: string
  doc: Y.Doc
  roomDoc: () => Y.Doc
  type: (word: string) => void
  erase: (count: number) => void
  html: () => string | null
  text: () => string
  offline: () => void
  online: () => void
  close: () => void
  refuse: () => void
  unconfirmed: () => void
  reconnect: (to?: string) => Promise<Window>
}

const texts = createTexts([])

export function paragraphs(doc: Y.Doc) {
  return doc.getXmlFragment(FIELD)
}

export function typeInto(doc: Y.Doc, word: string, after?: { block: number, index: number }) {
  const fragment = paragraphs(doc)
  const into = after && (fragment.get(after.block) as Y.XmlElement | undefined)?.get(0)
  if (after && into instanceof Y.XmlText) {
    doc.transact(() => into.insert(after.index, ` ${word}`))
    return
  }
  doc.transact(() => {
    let last = fragment.get(fragment.length - 1) as Y.XmlElement | undefined
    if (!last) {
      last = new Y.XmlElement('paragraph')
      fragment.insert(0, [last])
    }
    let line = last.get(0) as Y.XmlText | undefined
    if (!line) {
      line = new Y.XmlText()
      last.insert(0, [line])
    }
    line.insert(line.length, line.length ? ` ${word}` : word)
  })
}

export function eraseFrom(doc: Y.Doc, count: number) {
  const fragment = paragraphs(doc)
  const line = (fragment.get(fragment.length - 1) as Y.XmlElement | undefined)?.get(0) as Y.XmlText | undefined
  line && line.length && doc.transact(() => line.delete(Math.max(0, line.length - count), Math.min(count, line.length)))
}

export function rowFor(words: string[], { gen = 0, term = 1, lineage = 'l-1', server = 'old', ops = 0, deletes, ran, version = 3, signedWith = blobs }: { gen?: number, term?: number, lineage?: string, server?: string, ops?: number, deletes?: DeletedAt[], ran?: OpRan[], version?: number, signedWith?: TextBlobs } = {}) {
  const doc = new Y.Doc()
  words.forEach(word => typeInto(doc, word))
  const htmlHash = texts.hash(texts.toHtml(doc))
  return { state: signedWith.encode({ y: Y.encodeStateAsUpdate(doc), gen, lineage, term, server, ops, deletes, ran }, htmlHash), htmlHash, version }
}

export async function createOwnerSite({ servers: names = ['a', 'b'], hooks = () => ({}), relayHooks = () => ({}), unsigned = false, stored, ...options }: FakeApiOptions & { servers?: string[], hooks?: (server: string) => OwnerHooks, relayHooks?: (server: string) => RelayHooks, unsigned?: boolean, stored?: (html: string) => string } = {}) {
  const siteTexts = stored ? createTexts([{ toStoredHtml: stored }]) : texts
  const redis = createFakeRedis()
  const clock = createFakeClock(redis)
  const fake = createFakeCwaApi({ iri: LIVE, publishable: false, ...options })
  const text = { site: SITE, iri: LIVE, field: 'html' }
  const calls: Call[] = []
  const faults: { when: (call: Call) => boolean, fault: Fault, times: number }[] = []
  const stories = new Map<string, Window & { unlink: () => void }>()
  const asked = new Map<string, { inbox: ToWindow[] }>()
  const flushed: string[] = []
  const windows = {
    tell(conn: string, message: ToWindow) {
      site.told.forEach(listener => listener(conn, message))
      const window = stories.get(conn)
      if (!window) {
        asked.get(conn)?.inbox.push(message)
        return
      }
      window.inbox.push(message)
      window.heard?.(message)
    },
    close(conn: string, why: CloseWhy) {
      const window = stories.get(conn)
      window && Object.assign(window, { cut: true, closed: why })
      window?.unlink()
    },
    flush: async (room: string) => {
      flushed.push(room)
    },
    allowed: (conn: string) => site.allowed(conn),
  }
  const crashed = new Set<string>()
  let made = 0

  function answer(call: Call): ApiResponse {
    const url = new URL(call.url)
    const query = call.request.query ?? {}
    try {
      const body = fake.handle(call.request.headers.cookie ?? '', url.pathname, { method: call.request.method, headers: call.request.headers, body: structuredClone(call.sent), query })
      const version = (body as { _metadata?: { version?: number } } | undefined)?._metadata?.version
      return { status: call.request.method === 'POST' ? 201 : 200, headers: { ...(version !== undefined && { etag: `"${version}"` }) }, body: structuredClone(body) }
    }
    catch (error) {
      const { statusCode, data } = error as { statusCode?: number, data?: unknown }
      if (!statusCode) {
        throw error
      }
      return { status: statusCode, headers: {}, body: structuredClone(data) }
    }
  }

  const fetchOf = (server: string): ApiFetch => async (url, request) => {
    if (crashed.has(server)) {
      return new Promise(() => {})
    }
    const call: Call = { server, url, request: { ...request, body: bodyOf(request.body) }, sent: request.body, at: clock.now() }
    calls.push(call)
    const reply = replyTo(call)
    const settled = () => call.settled = true
    reply instanceof Promise ? reply.then(settled, settled) : settled()
    return reply
  }

  function replyTo(call: Call): ApiResponse | Promise<ApiResponse> {
    const at = faults.findIndex(({ when }) => when(call))
    const fault = at >= 0 ? faults[at]!.fault : undefined
    if (at >= 0 && --faults[at]!.times <= 0) {
      faults.splice(at, 1)
    }
    if (typeof fault === 'function') {
      call.response = fault(call) ?? answer(call)
      return call.response
    }
    if (typeof fault === 'object' && fault.landsAt !== undefined) {
      clock.after(fault.landsAt, () => call.response = answer(call))
      return new Promise((_, reject) => clock.after(fault.delay, () => reject(new Error('timeout'))))
    }
    if (typeof fault === 'object') {
      return new Promise(resolve => clock.after(fault.delay, () => resolve(call.response = fault.status === undefined ? answer(call) : { status: fault.status, headers: {}, body: { detail: 'fault' } })))
    }
    if (typeof fault === 'number') {
      call.response = { status: fault, headers: {}, body: { detail: 'fault' } }
      return call.response
    }
    if (fault === 'hang' || fault === 'lost' || fault === 'lands-late') {
      fault === 'lost' && (call.response = answer(call))
      return new Promise((_, reject) => clock.after(20_000, () => {
        fault === 'lands-late' && (call.response = answer(call))
        reject(new Error('timeout'))
      }))
    }
    call.response = answer(call)
    return call.response
  }

  const rowsOf = () => [fake.api.draftState, fake.api.state].flatMap(stored => stored ? [decodeBlob(stored.state, stored.htmlHash)] : []).filter(blob => !!blob)
  const load = (name: string) => rowsOf().find(blob => blob.gen === parseRoom(name)?.gen)?.y

  const servers = new Map<string, { owning: OwningServer, rooms: ReturnType<typeof createFakeRooms>, clients: { quit: () => Promise<unknown> }[] }>()
  for (const name of names) {
    const rooms = createFakeRooms(redis, name, load, clock.for(name), { watched: true })
    const clients = [redis.client(`${name}:commands`), redis.client(`${name}:subscriber`)] as const
    const owning = await createOwningServer({ site: SITE, server: name, redis: clients[0], subscriber: clients[1], clock: clock.for(name), apiUrl: API_URL, fetch: fetchOf(name), ...(!unsigned && { contributorsKey: createPrivateKey(BUNDLE_PRIVATE_KEY) }), openRoom: async (room: string) => {
      await site.opening(name)
      return rooms.open(room)
    }, texts: siteTexts, blobs: siteBlobs, origin: { source: 'local' }, lone: false, connectionOf, ownerHooks: () => hooks(name), relayHooks: relayHooks(name), windows })
    servers.set(name, { owning, rooms, clients: [...clients, { quit: rooms.close }] })
  }

  const server = (name: string) => servers.get(name)!
  const genOf = () => names.map(name => server(name).owning.owner(text)?.room()?.gen).find(gen => gen !== undefined) ?? Math.max(0, ...rowsOf().map(blob => blob.gen))

  const site = {
    opening: async (_server: string): Promise<void> => {},
    redis,
    clock,
    fake,
    api: fake.api,
    text,
    texts: siteTexts,
    calls,
    writes: () => calls.filter(({ request }) => request.method !== 'GET'),
    fault(when: (call: Call) => boolean, fault: Fault, times = 1) {
      faults.push({ when, fault, times })
    },
    server,
    owner: (name: string) => server(name).owning.owner(text),
    owners: () => names.filter(name => !crashed.has(name) && server(name).owning.owner(text)?.acting()),
    lease: () => redis.client('test:lease').get(`${SITE}:owner:${LIVE}#html`),
    flushed,
    allowed: async (_conn: string) => true,
    told: [] as ((conn: string, message: ToWindow) => void)[],
    async request(at: string, cookie = `admin-${made + 1}`, iri = LIVE) {
      const id = `${at}-request-${++made}`
      const inbox: ToWindow[] = []
      asked.set(id, { inbox })
      const room = roomName({ site: SITE, iri: LIVE, field: 'html', gen: genOf() })
      await server(at).owning.relay.join({ id, text, iri, room, cookie, user: userOf(cookie), canWrite: true })
      await settled()
      return { id, cookie, room, inbox, send: (message: Messages['fromWindow']) => server(at).owning.relay.heard(id, message), close: () => server(at).owning.relay.leave(id) }
    },
    async open(at: string, cookie = `user-${made + 1}`, { iri = LIVE, canWrite = true, gen, doc = new Y.Doc({ gc: false }), ids = [], prepare, id = `${at}-window-${++made}` }: { iri?: string, canWrite?: boolean, gen?: number, doc?: Y.Doc, ids?: number[], prepare?: (window: Window) => void, id?: string } = {}) {
      const room = roomName({ site: SITE, iri: LIVE, field: 'html', gen: gen ?? genOf() })
      const hosted = server(at)
      const seat = hosted.rooms.seat(room)
      let link: ReturnType<typeof connectWindow> | undefined
      let unlinked = false
      const window: Window & { unlink: () => void } = {
        id,
        inbox: [],
        joined: Promise.resolve({}),
        cut: false,
        send: message => hosted.owning.relay.heard(id, message),
        unlink() {
          unlinked = true
          link?.close()
          seat.leave()
        },
        server: at,
        cookie,
        room,
        doc,
        roomDoc: () => seat.document,
        type: word => typeInto(doc, word),
        erase: count => eraseFrom(doc, count),
        html: () => texts.toHtml(doc),
        text: () => texts.plain(texts.toHtml(doc)),
        offline: () => link?.offline(),
        online: () => link?.online(),
        close() {
          window.unlink()
          hosted.owning.relay.leave(id)
        },
        refuse() {
          window.unlink()
          hosted.owning.relay.refuse(id, { text, person: personKey(SITE, cookie) })
        },
        unconfirmed: () => hosted.owning.relay.unconfirmed(id),
        reconnect: (to = at) => site.open(to, cookie, { iri, canWrite, doc }),
      }
      stories.set(id, window)
      const named = new Set([doc.clientID, ...ids])
      const joined = window.joined = seat.ready.then((): Promise<{ lineage?: number }> | { lineage?: number } => unlinked ? {} : hosted.owning.relay.join({ id, text, iri, room, doc: seat.document, ids: named, cookie, user: userOf(cookie), canWrite }))
      const unapplied = () => {
        window.closed = 'unapplied'
        window.close()
      }
      prepare?.(window)
      joined.then(({ lineage }) => lineage === undefined && !unlinked && (link = connectWindow(doc, seat.document, id, { ids: named, unapplied })))
      await settled()
      return window as Window
    },
    stored: () => fake.api.live.html,
    storedState: (iri = LIVE) => decodeBlob(fake.api.stateOf(iri)?.state, fake.api.stateOf(iri)?.htmlHash),
    gen: () => genOf(),
    projected(iri = LIVE) {
      const blob = site.storedState(iri)
      if (!blob) {
        return undefined
      }
      const doc = new Y.Doc()
      Y.applyUpdate(doc, blob.y)
      return texts.toHtml(doc)
    },
    async crash(name: string) {
      clock.pause(name)
      clock.forget(name)
      crashed.add(name)
      await Promise.all(server(name).clients.map(client => client.quit().catch(() => {})))
    },
    advance: (ms: number) => clock.advance(ms),
    settle: () => clock.advance(0),
  }
  return site
}

export type OwnerSite = Awaited<ReturnType<typeof createOwnerSite>>
