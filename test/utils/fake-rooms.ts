// Hocuspocus's rooms on one server: a doc per room name, watched when asked so a test fails when one changes from anything but a window's connection, Redis, its load or its server's room entry, loaded as onLoadDocument would and handed over once another server holding it has sent its state or the Redis extension's wait for it runs out, kept in step with the other servers' through the fake Redis as the extension does, their states exchanged again once this server's Redis connection is back, each copy counted behind while it lacks the others' state, and unloaded once the last connection to it closes, and windows connected to a server's doc, closed as unapplied when an update isn't whole or brings items under an editor ID they were not let in with, each keeping nothing it can't place yet, as a browser's window doesn't, and sent every change to its room, its own included, as Hocuspocus sends them.
import * as Y from 'yjs'
import { HOCUSPOCUS_REDIS } from '../../src/runtime/server/owner/hocuspocus'
import type { Clock } from '../../src/runtime/server/owner/ports'
import { acceptedIfWhole } from '../../src/runtime/server/text/update-guard'
import type { Accepted } from '../../src/runtime/server/text/update-guard'
import type { FakeRedis } from './fake-redis'
import { watchRoom } from './room-watch'
import { dropWaiting } from '../../src/runtime/co-editing/waiting'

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

export function createFakeRooms(redis: FakeRedis, server: string, load: (name: string) => Uint8Array | undefined, clock: Pick<Clock, 'after'>, { watched = false } = {}) {
  const client = redis.client(`rooms:${server}`)
  const docs = new Map<string, Y.Doc>()
  const ready = new Map<Y.Doc, Promise<void>>()
  const waiting = new Map<Y.Doc, () => void>()
  const behind = new Set<Y.Doc>()
  const seats = new Map<string, number>()
  const channel = (name: string) => `hocuspocus:${name}`

  const share = (name: string, doc: Y.Doc) => client.publish(channel(name), JSON.stringify({ from: server, update: encode(Y.encodeStateAsUpdate(doc)) })).catch(() => {})
  const ask = (name: string) => client.publish(channel(name), JSON.stringify({ from: server, ask: true })).catch(() => {})

  client.on('message', (from, text) => {
    const name = from.slice('hocuspocus:'.length)
    const doc = docs.get(name)
    const message = JSON.parse(text) as { from: string, ask?: true, update?: string }
    if (!doc || message.from === server) {
      return
    }
    if (message.update) {
      Y.applyUpdate(doc, decode(message.update), REDIS)
      behind.delete(doc)
      waiting.get(doc)?.()
    }
    message.ask && share(name, doc)
  })

  client.on('ready', () => docs.forEach((doc, name) => {
    behind.add(doc)
    share(name, doc)
    ask(name)
  }))

  async function peers(name: string, doc: Y.Doc) {
    await client.subscribe(channel(name))
    const [, count] = await client.pubsub('NUMSUB', channel(name)).catch((): [string, number] => [channel(name), 2])
    if (count <= 1) {
      await ask(name)
      return
    }
    behind.add(doc)
    const heard = new Promise<void>((resolve) => {
      waiting.set(doc, resolve)
      clock.after(HOCUSPOCUS_REDIS.awaitInitialSyncTimeout, resolve)
    })
    await ask(name)
    await heard
    waiting.delete(doc)
  }

  function doc(name: string) {
    const known = docs.get(name)
    if (known) {
      return known
    }
    const made = new Y.Doc({ gc: false })
    docs.set(name, made)
    const stored = load(name)
    stored && Y.applyUpdate(made, stored, LOADED)
    watched && watchRoom(made, origin => origin === REDIS || origin === LOADED || !!connectionOf(origin))
    made.on('update', (_update: Uint8Array, origin: unknown) => docs.get(name) === made && origin !== REDIS && share(name, made))
    ready.set(made, peers(name, made).catch(() => {}))
    return made
  }

  function unload(name: string, document: Y.Doc) {
    if (docs.get(name) !== document) {
      return
    }
    docs.delete(name)
    seats.delete(name)
    client.unsubscribe(channel(name)).catch(() => {})
  }

  function seat(name: string) {
    const document = doc(name)
    seats.set(name, (seats.get(name) ?? 0) + 1)
    let left = false
    return {
      document,
      ready: ready.get(document)!,
      leave() {
        if (left || docs.get(name) !== document) {
          return
        }
        left = true
        const still = (seats.get(name) ?? 1) - 1
        still > 0 ? seats.set(name, still) : unload(name, document)
      },
    }
  }

  const direct = { opened: [] as string[], disconnected: [] as string[] }
  let unloading = Promise.resolve()

  return {
    doc,
    docs,
    direct,
    seat,
    behind: (name: string) => !!docs.get(name) && behind.has(docs.get(name)!),
    open: async (name: string) => {
      const { document, ready, leave } = seat(name)
      direct.opened.push(name)
      await ready
      return {
        document,
        transact: async (change: (doc: Y.Doc) => void) => document.transact(() => change(document), { source: 'local' }),
        disconnect: async () => {
          direct.disconnected.push(name)
          await unloading
          leave()
        },
      }
    },
    unloadSlowly: (until: Promise<void>) => unloading = until,
    close: () => client.quit().catch(() => {}),
  }
}

export function connectWindow(window: Y.Doc, server: Y.Doc, id: string, { ids, unapplied }: { ids?: ReadonlySet<number>, unapplied?: () => void } = {}) {
  let online = true
  const takes = (accepted: Accepted | undefined) => !ids || (!!accepted && accepted.clients.every(client => ids.has(client)))
  const apply = (update: Uint8Array, accepted: Accepted | undefined) => takes(accepted) ? Y.applyUpdate(server, update, connectionOrigin(id, accepted)) : unapplied?.()
  const send = (update: Uint8Array) => apply(update, acceptedIfWhole(server, update))
  const sync = () => {
    const update = Y.encodeStateAsUpdate(window, Y.encodeStateVector(server))
    const accepted = acceptedIfWhole(server, update)
    apply(update, accepted && { ...accepted, synced: true })
  }
  const toServer = (update: Uint8Array, origin: unknown) => online && origin !== FROM_SERVER && send(update)
  const toWindow = (update: Uint8Array) => online && Y.applyUpdate(window, update, FROM_SERVER)
  const placeOnly = (transaction: Y.Transaction) => transaction.origin === FROM_SERVER && dropWaiting(window)
  window.on('afterTransaction', placeOnly)
  window.on('update', toServer)
  server.on('update', toWindow)
  Y.applyUpdate(window, Y.encodeStateAsUpdate(server), FROM_SERVER)
  sync()
  return {
    offline() {
      online = false
    },
    online() {
      online = true
      Y.applyUpdate(window, Y.encodeStateAsUpdate(server), FROM_SERVER)
      sync()
    },
    close() {
      online = false
      window.off('afterTransaction', placeOnly)
      window.off('update', toServer)
      server.off('update', toWindow)
    },
  }
}
