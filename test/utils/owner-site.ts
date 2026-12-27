// A site of servers that co-edit one text through its owner: the fake Redis on a fake clock, the fake API, each server's rooms, relay, owner and its rooms' own load, and windows that join once their room has loaded and type into the text's one room, typing asked of them before then typed once they have joined, as an editor is read-only until it syncs.
import * as Y from 'yjs'
import { roomName } from '../../src/runtime/co-editing/room-name'
import type { TextBlobs } from '../../src/runtime/server/text/state-blob'
import { blobs, decodeBlob, siteBlobs } from './signed-blobs'
import { createTexts } from '../../src/runtime/server/text/text'
import { FIELD } from '../../src/runtime/server/text/y-document'
import { createOwningServer } from '../../src/runtime/server/owner/server'
import { rememberedGen } from '../../src/runtime/server/owner/present'
import { createLoad } from '../../src/runtime/server/hooks/load'
import { SESSION_CLOSES } from '../../src/runtime/server/hooks/closes'
import type { Person } from '../../src/runtime/server/hooks/sessions'
import type { OwningServer } from '../../src/runtime/server/owner/server'
import type { OwnerHooks } from '../../src/runtime/server/owner/owner'
import type { CloseWhy, RelayHooks } from '../../src/runtime/server/relay/relay'
import type { ApiFetch, ApiRequest, ApiResponse } from '../../src/runtime/server/owner/ports'
import type { Messages } from '../../src/runtime/co-editing/protocol'
import { createFakeRedis } from './fake-redis'
import { createFakeClock, settled } from './fake-clock'
import { createFakeCwaApi } from './fake-cwa-api'
import type { FakeApiOptions } from './fake-cwa-api'
import { connectionOf, connectWindow, createFakeRooms } from './fake-rooms'

export const SITE = 'example.com'
export const API_URL = 'https://api.example.com'
export const LIVE = '/_api/component/html_contents/1'

export interface Call { server: string, url: string, request: ApiRequest, response?: ApiResponse, at: number }

type Fault = 'lost' | 'hang' | 'lands-late' | number | { delay: number, landsAt?: number } | ((call: Call) => ApiResponse | undefined)

type ToWindow = Messages['toWindow']

export interface Window {
  id: string
  inbox: ToWindow[]
  joined: Promise<{ lineage?: number }>
  heard?: (message: ToWindow) => void
  send: (message: Messages['fromWindow']) => void
  cut: boolean
  closed?: CloseWhy
  server: string
  cookie: string
  room: string
  doc: Y.Doc
  type: (word: string) => void
  erase: (count: number) => void
  html: () => string | null
  text: () => string
  offline: () => void
  online: () => void
  close: () => void
  refuse: () => void
  reconnect: (to?: string) => Promise<Window>
}

const texts = createTexts([])

export function paragraphs(doc: Y.Doc) {
  return doc.getXmlFragment(FIELD)
}

export function typeInto(doc: Y.Doc, word: string) {
  const fragment = paragraphs(doc)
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

export function rowFor(words: string[], { gen = 0, term = 1, lineage = 'l-1', server = 'old', ops = 0, version = 3, signedWith = blobs }: { gen?: number, term?: number, lineage?: string, server?: string, ops?: number, version?: number, signedWith?: TextBlobs } = {}) {
  const doc = new Y.Doc()
  words.forEach(word => typeInto(doc, word))
  const htmlHash = texts.hash(texts.toHtml(doc))
  return { state: signedWith.encode({ y: Y.encodeStateAsUpdate(doc), gen, lineage, term, server, ops }, htmlHash), htmlHash, version }
}

export async function createOwnerSite({ servers: names = ['a', 'b'], hooks = () => ({}), relayHooks = () => ({}), ...options }: FakeApiOptions & { servers?: string[], hooks?: (server: string) => OwnerHooks, relayHooks?: (server: string) => RelayHooks } = {}) {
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
      const body = fake.handle(call.request.headers.cookie ?? '', url.pathname, { method: call.request.method, headers: call.request.headers, body: structuredClone(call.request.body), query })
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
    const call: Call = { server, url, request, at: clock.now() }
    calls.push(call)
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
      return new Promise(resolve => clock.after(fault.delay, () => resolve(call.response = answer(call))))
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

  const loaderFetchOf = (server: string): ApiFetch => async (url, request) => crashed.has(server) ? new Promise(() => {}) : answer({ server, url, request, at: clock.now() })

  const servers = new Map<string, { owning: OwningServer, rooms: ReturnType<typeof createFakeRooms>, clients: { quit: () => Promise<unknown> }[] }>()
  for (const name of names) {
    const clients = [redis.client(`${name}:commands`), redis.client(`${name}:subscriber`)] as const
    const loads: { load?: ReturnType<typeof createLoad> } = {}
    const rooms = createFakeRooms(redis, name, (room, who) => who ? loads.load!({ documentName: room, context: who }) : undefined, clock.for(name))
    const owning = await createOwningServer({ site: SITE, server: name, redis: clients[0], subscriber: clients[1], clock: clock.for(name), apiUrl: API_URL, fetch: fetchOf(name), openRoom: rooms.open, texts, blobs: siteBlobs, origin: { source: 'local' }, lone: false, connectionOf, ownerHooks: () => hooks(name), relayHooks: relayHooks(name), windows })
    loads.load = createLoad({ server: name, clock: clock.for(name), blobs: siteBlobs, remembered: of => rememberedGen(clients[0], of), siteOf: async () => ({ relay: owning.relay, fetch: loaderFetchOf(name) }) })
    servers.set(name, { owning, rooms, clients: [...clients, { quit: rooms.close }] })
  }

  const server = (name: string) => servers.get(name)!
  const genOf = () => names.map(name => server(name).owning.owner(text)?.room()?.gen).find(gen => gen !== undefined) ?? Math.max(0, ...rowsOf().map(blob => blob.gen))

  const site = {
    redis,
    clock,
    fake,
    api: fake.api,
    text,
    texts,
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
      await server(at).owning.relay.join({ id, text, iri, room, cookie, canWrite: true })
      await settled()
      return { id, cookie, room, inbox, send: (message: Messages['fromWindow']) => server(at).owning.relay.heard(id, message), close: () => server(at).owning.relay.leave(id) }
    },
    async open(at: string, cookie = `user-${made + 1}`, { iri = LIVE, canWrite = true, gen, doc = new Y.Doc(), prepare, id = `${at}-window-${++made}` }: { iri?: string, canWrite?: boolean, gen?: number, doc?: Y.Doc, prepare?: (window: Window) => void, id?: string } = {}) {
      const room = roomName({ site: SITE, iri: LIVE, field: 'html', gen: gen ?? genOf() })
      const hosted = server(at)
      const person: Person = { id, key: cookie, user: cookie, cookie, site: SITE, text, iri, room, target: fake.api.gone.has(LIVE) ? iri : fake.api.draft?.iri ?? iri, ids: new Set() }
      const seat = hosted.rooms.seat(room, person)
      let link: ReturnType<typeof connectWindow> | undefined
      let unlinked = false
      let early: (() => void)[] = []
      const once = (edit: () => void) => link ? edit() : early.push(edit)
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
        type: word => once(() => typeInto(doc, word)),
        erase: count => once(() => eraseFrom(doc, count)),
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
          hosted.owning.relay.refuse(id)
        },
        reconnect: (to = at) => site.open(to, cookie, { iri, canWrite, doc }),
      }
      stories.set(id, window)
      window.joined = seat.ready.then(async () => {
        if (unlinked) {
          person.loader && hosted.owning.relay.leave(person.loader)
          return {}
        }
        const joining = await hosted.owning.relay.join({ id, text, iri, room, doc: seat.document, cookie, canWrite })
        person.loader && hosted.owning.relay.leave(person.loader)
        person.loader = undefined
        if (joining.lineage === undefined && !unlinked) {
          link = connectWindow(doc, seat.document, id)
          early.splice(0).forEach(edit => edit())
        }
        early = []
        return joining
      }, (error: { reason?: string }) => {
        windows.close(id, (Object.keys(SESSION_CLOSES) as CloseWhy[]).find(why => SESSION_CLOSES[why as keyof typeof SESSION_CLOSES].reason === error.reason) ?? 'expired')
        return {}
      })
      prepare?.(window)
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
