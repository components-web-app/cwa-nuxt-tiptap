// Relays on their own for their specs: the fake Redis on a fake clock, each relay's rooms watched for changes outside room entry, an owner that only hears and speaks on the text's op channel, and windows that sync with their server's room doc, whose messages wait until their join is in as a session's inbox holds them, each closed session left as Hocuspocus would, after the close or, when a spec asks, on it.
import * as Y from 'yjs'
import { vi } from 'vitest'
import { decodeMessage, encodeMessage } from '../../src/runtime/co-editing/protocol'
import type { Messages } from '../../src/runtime/co-editing/protocol'
import { roomName } from '../../src/runtime/co-editing/room-name'
import { createInbox } from '../../src/runtime/server/linking/inbox'
import { createBus } from '../../src/runtime/server/owner/bus'
import { namesOf } from '../../src/runtime/server/owner/names'
import type { Text } from '../../src/runtime/server/owner/names'
import type { ApiFetch } from '../../src/runtime/server/owner/ports'
import { createRelay } from '../../src/runtime/server/relay/relay'
import type { CloseWhy, Relay } from '../../src/runtime/server/relay/relay'
import { createFakeRedis } from './fake-redis'
import { userOf } from './fake-cwa-api'
import { createFakeClock, settled } from './fake-clock'
import { connectionOf, connectWindow, createFakeRooms } from './fake-rooms'

export const SITE = 'example.com'
export const LIVE = '/_api/component/html_contents/1'
export const API_URL = 'https://api.example.com'

type Op = Messages['op']
type ToWindow = Messages['toWindow']
type OpBody = Op extends infer M ? M extends Op ? Omit<M, 'term'> : never : never

export const roomAt = (gen = 0, iri = LIVE) => roomName({ site: SITE, iri, field: 'html', gen })

export interface RelayWindow {
  id: string
  server: string
  room: string
  doc: Y.Doc
  inbox: ToWindow[]
  closed?: CloseWhy
  told: <T extends ToWindow['type']>(type: T) => Extract<ToWindow, { type: T }>[]
  send: (message: Messages['fromWindow']) => void
  type: (words: string) => void
  offline: () => void
  online: () => void
  locked: (opId: string) => void
  close: () => void
}

export function typeInto(doc: Y.Doc, words: string) {
  const fragment = doc.getXmlFragment('default')
  doc.transact(() => {
    let paragraph = fragment.get(0) as Y.XmlElement | undefined
    if (!paragraph) {
      paragraph = new Y.XmlElement('paragraph')
      fragment.insert(0, [paragraph])
    }
    let line = paragraph.get(0) as Y.XmlText | undefined
    if (!line) {
      line = new Y.XmlText()
      paragraph.insert(0, [line])
    }
    line.insert(line.length, words)
  })
}

export const textIn = (doc: Y.Doc) => ((doc.getXmlFragment('default').get(0) as Y.XmlElement | undefined)?.get(0) as Y.XmlText | undefined)?.toString() ?? ''

export async function createRelayWorld({ servers: names = ['a'], fetch = vi.fn<ApiFetch>(async () => ({ status: 200, headers: {}, body: {} })), flush = async () => {}, leaves = 'after' }: { servers?: string[], fetch?: ApiFetch, flush?: (room: string) => Promise<void>, leaves?: 'after' | 'on-close' } = {}) {
  const redis = createFakeRedis()
  const clock = createFakeClock(redis)
  const text: Text = { site: SITE, iri: LIVE, field: 'html' }
  const channels = namesOf(text)
  const heard: Op[] = []
  const local: Op[] = []
  const owned: string[] = []
  const windows = new Map<string, RelayWindow & { unlink: () => void }>()
  const relays = new Map<string, { relay: Relay, rooms: ReturnType<typeof createFakeRooms> }>()
  const ownerClient = redis.client('owner')
  ownerClient.on('message', (_channel, raw) => {
    const message = decodeMessage('op', raw)
    message && heard.push(message)
  })
  await ownerClient.subscribe(channels.op)
  let made = 0
  let term = 1

  for (const name of names) {
    const rooms = createFakeRooms(redis, name, () => undefined, clock.for(name), { watched: true })
    const relay = await createRelay({
      site: SITE,
      server: name,
      bus: createBus(redis.client(`${name}:commands`), redis.client(`${name}:subscriber`), clock.for(name)),
      redis: redis.client(`${name}:redis`),
      clock: clock.for(name),
      apiUrl: API_URL,
      fetch,
      connectionOf,
      own: () => owned.push(name),
      toOwner: (_text, message) => local.push(message),
      windows: {
        tell(conn, message) {
          windows.get(conn)?.inbox.push(message)
        },
        close(conn, why) {
          const window = windows.get(conn)
          if (!window || window.closed) {
            return
          }
          window.closed = why
          window.unlink()
          leaves === 'on-close' ? relay.leave(conn) : queueMicrotask(() => relay.leave(conn))
        },
        flush,
        allowed: async () => true,
        doc: room => rooms.docs.get(room),
      },
    })
    relays.set(name, { relay, rooms })
  }

  const world = {
    redis,
    clock,
    text,
    heard,
    local,
    owned,
    relay: (name = names[0]!) => relays.get(name)!.relay,
    roomDoc: (room = roomAt(), name = names[0]!) => relays.get(name)!.rooms.doc(room),
    of: <T extends Op['type']>(type: T) => heard.filter((message): message is Extract<Op, { type: T }> => message.type === type),
    async say(message: OpBody, at = term) {
      term = at
      await redis.client('owner:say').publish(channels.op, encodeMessage('op', { ...message, term: at } as Op))
      await settled()
    },
    async open({ server = names[0]!, gen = 0, cookie = `user-${made + 1}`, user = userOf(cookie), doc = new Y.Doc(), canWrite = true, joining = (_: RelayWindow) => {} } = {}) {
      const room = roomAt(gen)
      const hosted = relays.get(server)!
      const id = `${server}:socket-${++made}:${room}:session-${made}`
      const serverDoc = hosted.rooms.doc(room)
      const link = connectWindow(doc, serverDoc, id)
      const sent = createInbox<Messages['fromWindow']>()
      const window: RelayWindow & { unlink: () => void } = {
        id,
        server,
        room,
        doc,
        inbox: [],
        told: type => window.inbox.filter((message): message is any => message.type === type),
        send: message => sent.put(message),
        type: words => typeInto(doc, words),
        offline: () => link.offline(),
        online: () => link.online(),
        locked: opId => sent.put({ type: 'locked', opId, sv: Y.encodeStateVector(doc), seen: Y.encodeSnapshot(Y.snapshot(doc)) }),
        unlink: () => link.close(),
        close() {
          window.unlink()
          hosted.relay.leave(id)
        },
      }
      windows.set(id, window)
      const joined = hosted.relay.join({ id, text, iri: LIVE, room, doc: serverDoc, ids: new Set([doc.clientID]), cookie, user, canWrite })
      joining(window)
      await joined
      sent.open(message => hosted.relay.heard(id, message))
      await settled()
      return window as RelayWindow
    },
    advance: (ms: number) => clock.advance(ms),
  }
  return world
}

export type RelayWorld = Awaited<ReturnType<typeof createRelayWorld>>
