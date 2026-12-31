// Makes, once per site, this server's relay and owners for that site's texts, the API fetch its requests go through, signed with the site's key when it has one, and the plain-request entry for an admin's actions, with the relay's windows being this Hocuspocus's sessions.
import type { KeyObject } from 'node:crypto'
import type { Hocuspocus } from '@hocuspocus/server'
import type { $Fetch } from 'ofetch'
import { useNitroApp } from '#imports'
import { createCwaServerFetch } from '@cwa/nuxt/server'
import { encodeMessage } from '../co-editing/protocol'
import { createOwningServer } from './owner/server'
import type { OwningServer } from './owner/server'
import type { OwnerTexts } from './owner/core'
import type { StateBlobs } from './text/state-blob'
import type { Text } from './owner/names'
import { namesOf } from './owner/names'
import type { ApiFetch, Clock, Redis, Subscriber } from './owner/ports'
import { createOpEntry } from './operations/entry'
import { API_ORIGIN, createApiFetch } from './saving/api'
import type { CwaCollaborationRequest } from './access/site-host'
import { connTag } from './collaboration-log'
import type { CollaborationLog } from './collaboration-log'
import { isPerson } from './hooks/sessions'
import type { Sessions } from './hooks/sessions'

export interface Site { owning: OwningServer, entry: ReturnType<typeof createOpEntry>, fetch: ApiFetch }

const OWNER = { owner: true }

async function siteHeaders(host: string) {
  const request: CwaCollaborationRequest = { host, headers: {} }
  await useNitroApp().hooks.callHook('cwa:collaboration:request', request)
  return request.headers
}

export function createSites({ server, redis, subscriber, lone, clock, texts, blobs, log, sessions, contributorsKey, allowed, hocuspocus }: {
  server: string
  redis: Redis
  subscriber: Subscriber
  lone: boolean
  clock: Clock
  texts: OwnerTexts
  blobs: StateBlobs
  log: CollaborationLog
  sessions: Sessions
  contributorsKey?: KeyObject
  allowed: (conn: string) => Promise<boolean>
  hocuspocus: () => Hocuspocus
}) {
  const sites = new Map<string, Promise<Site>>()
  const owned = new Map<string, { site: string, text: Text }>()
  let requests = 0

  async function make(site: string): Promise<Site> {
    const fetch = createApiFetch(cookie => createCwaServerFetch({ cookie }) as $Fetch, () => siteHeaders(site))
    const made: { entry?: ReturnType<typeof createOpEntry> } = {}
    const owning = await createOwningServer({
      site,
      server,
      redis,
      subscriber,
      clock,
      apiUrl: API_ORIGIN,
      fetch,
      contributorsKey,
      async openRoom(name) {
        const direct = await hocuspocus().openDirectConnection(name, OWNER)
        return { document: direct.document, transact: change => direct.transact(change), disconnect: () => direct.disconnect() }
      },
      texts,
      blobs,
      origin: { source: 'local' },
      lone,
      connectionOf: (origin) => {
        const { source, connection } = (origin ?? {}) as { source?: string, connection?: { context?: unknown } }
        return source === 'connection' && isPerson(connection?.context) && connection.context.id ? { id: connection.context.id, accepted: connection.context.accepted } : undefined
      },
      ownerHooks(text) {
        const id = namesOf(text).id
        owned.set(id, { site, text })
        return {
          report: (room, message, conn) => conn ? sessions.connection(conn)?.sendStateless(message) : hocuspocus().documents.get(room)?.broadcastStateless(message),
          log: (event, fields) => log(event, fields as Parameters<CollaborationLog>[1]),
          warn: message => console.warn(`[@cwa/nuxt-tiptap] ${message}`),
          released: () => owned.delete(id),
          stoodDown: () => owned.delete(id),
        }
      },
      relayHooks: { refused: () => log('refused'), dropped: (conn, message) => log('dropped', { conn: connTag(conn), message }) },
      windows: {
        tell: (conn, message) => made.entry?.tell(conn, message) || sessions.connection(conn)?.sendStateless(encodeMessage('toWindow', message)),
        close: (conn, why) => {
          log('ended', { why, conn: connTag(conn) })
          sessions.close(conn, why)
        },
        flush: async (room) => {
          hocuspocus().documents.get(room)?.flush()
        },
        allowed,
        doc: room => hocuspocus().documents.get(room),
      },
    })
    made.entry = createOpEntry({ relay: owning.relay, clock, newId: () => `${server}:request:${++requests}` })
    return { owning, entry: made.entry, fetch }
  }

  return {
    of(site: string) {
      const known = sites.get(site) ?? make(site)
      sites.set(site, known)
      return known
    },
    all: () => [...sites.values()],
    owned: () => [...owned.values()],
  }
}

export type Sites = ReturnType<typeof createSites>
