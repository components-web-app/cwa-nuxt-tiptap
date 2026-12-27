// Hocuspocus's rooms on one server: a doc per room name, loaded as onLoadDocument would and kept in step with the other servers' through the fake Redis as the Redis extension does, and windows connected to a server's doc.
import * as Y from 'yjs'
import { acceptedIfWhole } from '../../src/runtime/server/text/update-guard'
import type { Accepted } from '../../src/runtime/server/text/update-guard'
import type { FakeRedis } from './fake-redis'

export const REDIS = { source: 'redis' }
const LOADED = { source: 'load' }
const FROM_SERVER = Symbol('from server')

export const connectionOrigin = (id: string, accepted?: Accepted) => ({ source: 'connection', connection: { id, accepted } })
export const connectionOf = (origin: unknown) => {
  const { source, connection } = (origin ?? {}) as { source?: string, connection?: { id?: string, accepted?: Accepted } }
  return source === 'connection' && connection?.id ? { id: connection.id, accepted: connection.accepted } : undefined
}

const encode = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64')
const decode = (text: string) => new Uint8Array(Buffer.from(text, 'base64'))

export function createFakeRooms(redis: FakeRedis, server: string, load: (name: string) => Uint8Array | undefined) {
  const client = redis.client(`rooms:${server}`)
  const docs = new Map<string, Y.Doc>()
  const channel = (name: string) => `hocuspocus:${name}`

  const share = (name: string, doc: Y.Doc) => client.publish(channel(name), JSON.stringify({ from: server, update: encode(Y.encodeStateAsUpdate(doc)) })).catch(() => {})

  client.on('message', (from, text) => {
    const name = from.slice('hocuspocus:'.length)
    const doc = docs.get(name)
    const message = JSON.parse(text) as { from: string, ask?: true, update?: string }
    if (!doc || message.from === server) {
      return
    }
    message.update && Y.applyUpdate(doc, decode(message.update), REDIS)
    message.ask && share(name, doc)
  })

  function doc(name: string) {
    const known = docs.get(name)
    if (known) {
      return known
    }
    const made = new Y.Doc({ gc: false })
    docs.set(name, made)
    const stored = load(name)
    stored && Y.applyUpdate(made, stored, LOADED)
    made.on('update', (_update: Uint8Array, origin: unknown) => origin !== REDIS && share(name, made))
    client.subscribe(channel(name)).then(() => client.publish(channel(name), JSON.stringify({ from: server, ask: true }))).catch(() => {})
    return made
  }

  const direct = { opened: [] as string[], disconnected: [] as string[] }
  let unloading = Promise.resolve()

  return {
    doc,
    docs,
    direct,
    open: async (name: string) => {
      const document = doc(name)
      direct.opened.push(name)
      return {
        document,
        transact: async (change: (doc: Y.Doc) => void) => document.transact(() => change(document), { source: 'local' }),
        disconnect: async () => {
          direct.disconnected.push(name)
          await unloading
        },
      }
    },
    unloadSlowly: (until: Promise<void>) => unloading = until,
    close: () => client.quit().catch(() => {}),
  }
}

export function connectWindow(window: Y.Doc, server: Y.Doc, id: string) {
  let online = true
  const send = (update: Uint8Array) => Y.applyUpdate(server, update, connectionOrigin(id, acceptedIfWhole(server, update)))
  const toServer = (update: Uint8Array, origin: unknown) => online && origin !== FROM_SERVER && send(update)
  const toWindow = (update: Uint8Array, origin: unknown) => online && connectionOf(origin)?.id !== id && Y.applyUpdate(window, update, FROM_SERVER)
  window.on('update', toServer)
  server.on('update', toWindow)
  Y.applyUpdate(window, Y.encodeStateAsUpdate(server), FROM_SERVER)
  send(Y.encodeStateAsUpdate(window, Y.encodeStateVector(server)))
  return {
    offline() {
      online = false
    },
    online() {
      online = true
      Y.applyUpdate(window, Y.encodeStateAsUpdate(server), FROM_SERVER)
      send(Y.encodeStateAsUpdate(window, Y.encodeStateVector(server)))
    },
    close() {
      online = false
      window.off('update', toServer)
      server.off('update', toWindow)
    },
  }
}
