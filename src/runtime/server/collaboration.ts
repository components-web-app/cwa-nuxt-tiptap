// Makes the site's own Hocuspocus for co-editing: this server's relay for the windows it holds and an owner for each text whose lease it takes, linked to the other servers through Redis, each window let in, checked again and sent away by its own cookie, and an admin's plain request to start or finish an action.
import { randomUUID } from 'node:crypto'
import { hostname } from 'node:os'
import { Hocuspocus } from '@hocuspocus/server'
import type { Connection, Extension } from '@hocuspocus/server'
import { Logger } from '@hocuspocus/extension-logger'
import type { $Fetch } from 'ofetch'
import { useNitroApp, useRuntimeConfig } from '#imports'
import { createCwaServerFetch } from '@cwa/nuxt/server'
import configs from '#tiptap-server-config'
import { decodeMessage, encodeMessage } from '../co-editing/protocol'
import type { Messages } from '../co-editing/protocol'
import { parseRoom } from '../co-editing/room-name'
import { createTexts } from './text/text'
import { limitMessages } from './text/message-limit'
import { createOwningServer } from './owning/server'
import type { OwningServer } from './owning/server'
import type { Text } from './owning/names'
import { namesOf } from './owning/names'
import { storeNothing } from './owning/hocuspocus'
import type { ApiFetch, Clock } from './owning/ports'
import { createOpEntry } from './operations/entry'
import { RoomNotReady } from './operations/load-room'
import type { EntryAnswer, OpRequest } from './operations/entry'
import { API_ORIGIN, createApiFetch } from './saving/api'
import { createAccess, personKey, RECHECK_MS } from './access/access'
import { createJoinThrottle } from './access/join-throttle'
import { refuse } from './access/refuse'
import { siteHost } from './access/site-host'
import type { CwaCollaborationRequest } from './access/site-host'
import { linkServers } from './linking/linked-servers'
import { createLoneRedis } from './linking/lone-redis'
import { collaborationLogOn, createCollaborationLog } from './collaboration-log'

interface Person { id: string, key: string, cookie: string, site: string, text: Text, iri: string, room: string }
type Site = { owning: OwningServer, entry: ReturnType<typeof createOpEntry>, fetch: ApiFetch }

const OWNER = { owner: true }
const LOAD_TRIES = 50
const LOAD_RETRY_MS = 200
const STATES = '/_/collaboration_states'
const ownerOf = (iri: string) => iri.includes('/page_data/') ? 'pageData' : 'component'
const isPerson = (context: unknown): context is Person => typeof (context as Person | undefined)?.id === 'string'

function readFlush(payload: string) {
  try {
    const { flush } = JSON.parse(payload) as { flush?: unknown }
    return typeof flush === 'string' ? flush : undefined
  }
  catch {
    return undefined
  }
}

class Refused extends Error {
  constructor(public status?: number) {
    super('Refused')
  }
}

export const clock: Clock = {
  now: Date.now,
  after(ms, run) {
    const timer = setTimeout(run, ms)
    timer.unref?.()
    return () => clearTimeout(timer)
  },
}

export type Collaboration = Awaited<ReturnType<typeof createCollaboration>>

export async function createCollaboration() {
  const texts = createTexts(configs)
  const server = randomUUID()
  const settings = useRuntimeConfig().cwa
  const log = createCollaborationLog({ enabled: collaborationLogOn(settings?.collaborationLog), host: hostname() })
  const connections = new Map<string, Connection>()
  const people = new Map<string, Person>()
  const stale = new Map<string, number>()
  const owned = new Map<string, { site: string, text: Text }>()
  const sites = new Map<string, Promise<Site>>()
  let requests = 0

  async function siteHeaders(host: string) {
    const request: CwaCollaborationRequest = { host, headers: {} }
    await useNitroApp().hooks.callHook('cwa:collaboration:request', request)
    return request.headers
  }

  const linked = await linkServers(settings ?? {}, {
    warn: (message) => {
      console.warn(`[@cwa/nuxt-tiptap] ${message}`)
      log(message.startsWith('Redis is back') ? 'redis-back' : 'redis-lost')
    },
    isLoaded: (name, document) => hocuspocus.documents.get(name) === document,
  }).catch((error) => {
    console.warn('[@cwa/nuxt-tiptap] Redis could not be set up; this server carries on alone.', (error as Error).message)
    return undefined
  })
  const { redis, subscriber, extension }: Awaited<ReturnType<typeof linkServers>> = linked ?? createLoneRedis()

  function siteOf(site: string) {
    let known = sites.get(site)
    if (!known) {
      const fetch = createApiFetch(cookie => createCwaServerFetch({ cookie }) as $Fetch, () => siteHeaders(site))
      known = (async () => {
        const made: { entry?: ReturnType<typeof createOpEntry> } = {}
        const owning = await createOwningServer({
          site,
          server,
          redis,
          subscriber,
          clock,
          apiUrl: API_ORIGIN,
          fetch,
          async openRoom(name) {
            const direct = await hocuspocus.openDirectConnection(name, OWNER)
            return { document: direct.document, transact: change => direct.transact(change), disconnect: () => direct.disconnect() }
          },
          texts,
          origin: { source: 'local' },
          connectionOf: (origin) => {
            const { source, connection } = (origin ?? {}) as { source?: string, connection?: Connection }
            return source === 'connection' && isPerson(connection?.context) ? connection.context.id : undefined
          },
          ownerHooks(text) {
            const id = namesOf(text).id
            owned.set(id, { site, text })
            return {
              report: (room, message, conn) => conn ? connections.get(conn)?.sendStateless(message) : hocuspocus.documents.get(room)?.broadcastStateless(message),
              log,
              failed: (_iri, status) => log('failed', { status }),
              released: () => owned.delete(id),
              stoodDown: () => owned.delete(id),
            }
          },
          relayHooks: { moved: conns => log('moved', { windows: conns.length }), refused: () => log('refused') },
          windows: {
            tell: (conn, message) => made.entry?.tell(conn, message) || connections.get(conn)?.sendStateless(encodeMessage('toWindow', message)),
            close: (conn, refused) => {
              const connection = connections.get(conn)
              connection && (refused ? refuse(connection) : connection.close())
            },
            flush: async (room) => {
              hocuspocus.documents.get(room)?.flush()
            },
            allowed: async (conn) => {
              const who = people.get(conn)
              return who ? access.confirm(who, true) : true
            },
          },
        })
        made.entry = createOpEntry({ relay: owning.relay, clock, newId: () => `${server}:request:${++requests}` })
        return { owning, entry: made.entry, fetch }
      })()
      sites.set(site, known)
    }
    return known
  }

  async function allowedStatus(site: string, cookie: string, iri: string, field: string) {
    const { fetch } = await siteOf(site)
    return (await fetch(`${API_ORIGIN}${STATES}`, { method: 'GET', headers: { cookie, 'x-cwa-background': '1' }, query: { [ownerOf(iri)]: iri, field } })).status
  }

  async function textOf(site: string, cookie: string, iri: string, field: string): Promise<Text> {
    const allowed = await allowedStatus(site, cookie, iri, field)
    if (allowed !== 200) {
      throw new Refused(allowed)
    }
    const { fetch } = await siteOf(site)
    const answer = await fetch(`${API_ORIGIN}${iri}`, { method: 'GET', headers: { cookie, 'x-cwa-background': '1' } })
    if (answer.status !== 200) {
      throw new Refused(answer.status)
    }
    const published = (answer.body as { publishedResource?: unknown } | undefined)?.publishedResource
    return { site, iri: typeof published === 'string' ? published : iri, field }
  }

  async function loadWhenSeeded(relay: OwningServer['relay'], id: string, room: string) {
    for (let tries = 1; ; tries++) {
      try {
        return await relay.load(id, room)
      }
      catch (error) {
        if (!(error instanceof RoomNotReady) || tries >= LOAD_TRIES) {
          throw error
        }
        await new Promise(resolve => clock.after(LOAD_RETRY_MS, () => resolve(undefined)))
      }
    }
  }

  function sendAway(key: string) {
    ;[...people.values()].filter(person => person.key === key).forEach(async (person) => {
      const connection = connections.get(person.id)
      ;(await siteOf(person.site)).owning.relay.refuse(person.id)
      connection && refuse(connection)
    })
  }

  const access = createAccess<Person>({
    async check({ site, cookie, iri, text }) {
      const status = await allowedStatus(site, cookie, iri, text.field)
      if (status !== 200) {
        throw Object.assign(new Error('Refused'), { status })
      }
    },
    refuse: sendAway,
  })

  // Each field on a page joins once over the tab's socket, so an office behind one address whose admins were signed
  // out needs room: 300 failed joins a minute is about ten of them reloading a thirty-field page each minute.
  const joins = createJoinThrottle({ limit: 300, windowMs: 60_000 })

  const hocuspocus: Hocuspocus = new Hocuspocus({
    quiet: true,
    extensions: [limitMessages(), access.extension, ...(extension ? [extension] : []), ...(import.meta.dev ? [new Logger() as Extension] : [])],
    ...storeNothing,
    async onAuthenticate({ requestHeaders, documentName, context, socketId }) {
      const room = parseRoom(documentName)
      const site = siteHost(requestHeaders)
      const cookie = requestHeaders.get('cookie') ?? ''
      const key = site && cookie ? personKey(site, cookie) : ''
      try {
        return await joins.join((context as { address?: string }).address ?? '', async () => {
          if (!room || !site || room.site.toLowerCase() !== site || !cookie) {
            throw new Refused()
          }
          const person: Person = { id: `${socketId}:${documentName}`, key, cookie, site, text: await textOf(site, cookie, room.iri, room.field), iri: room.iri, room: documentName }
          access.letIn(person)
          return person
        }, [...people.values()].some(person => person.key === key))
      }
      catch (error) {
        log('refused', { status: (error as Refused).status ?? 0 })
        throw error
      }
    },
    async onLoadDocument({ documentName, context }) {
      if (!isPerson(context)) {
        return
      }
      const { relay } = (await siteOf(context.site)).owning
      await relay.join({ id: context.id, text: context.text, iri: context.iri, room: documentName, cookie: context.cookie, canWrite: true })
      try {
        const loaded = await loadWhenSeeded(relay, context.id, documentName)
        if ('moved' in loaded) {
          stale.set(documentName, loaded.moved)
          return
        }
        return loaded.y
      }
      catch (error) {
        relay.leave(context.id)
        throw error
      }
    },
    async connected({ connection, context, documentName }) {
      if (!isPerson(context)) {
        return
      }
      connections.set(context.id, connection)
      people.set(context.id, context)
      log('opened', { document: documentName })
      const moved = stale.get(documentName)
      if (moved !== undefined) {
        connection.sendStateless(encodeMessage('toWindow', { type: 'moved', epoch: moved }))
        return
      }
      await (await siteOf(context.site)).owning.relay.join({ id: context.id, text: context.text, iri: context.iri, room: documentName, doc: connection.document, cookie: context.cookie, canWrite: true })
    },
    async onDisconnect({ context, documentName }) {
      if (!isPerson(context)) {
        return
      }
      log('closed', { document: documentName })
      connections.delete(context.id)
      people.delete(context.id)
      ;(await siteOf(context.site)).owning.relay.leave(context.id)
      ;[...people.values()].some(person => person.key === context.key) || access.forget(context.key)
      context.cookie = ''
    },
    async afterUnloadDocument({ documentName }) {
      log('unloaded', { document: documentName })
      stale.delete(documentName)
    },
    async onStateless({ payload, connection }) {
      const person = connection.context
      if (!isPerson(person)) {
        return
      }
      const { relay } = (await siteOf(person.site)).owning
      const message = decodeMessage('fromWindow', payload)
      if (message) {
        relay.heard(person.id, message as Messages['fromWindow'])
        return
      }
      const flush = readFlush(payload)
      if (flush) {
        const saved = await relay.flush(person.id)
        connection.sendStateless(JSON.stringify(saved ? { flushed: flush, saved } : { flushed: flush, failed: 0 }))
      }
    },
  })

  const rechecks = setInterval(() => {
    access.recheck([...people.values()])
  }, RECHECK_MS / 3)
  rechecks.unref()

  return {
    hocuspocus,
    async operate({ site, cookie, iri, field, body, closed }: OpRequest & { site: string, cookie: string, closed: Promise<unknown> }): Promise<EntryAnswer> {
      const text = await textOf(site, cookie, iri, field).catch(() => undefined)
      if (!text) {
        return { fail: 'refused' }
      }
      return (await siteOf(site)).entry.handle({ text, iri, cookie, body, closed })
    },
    async stop() {
      clearInterval(rechecks)
      const nitroWaits = Number.parseInt(process.env.NITRO_SHUTDOWN_TIMEOUT || '', 10) || 30_000
      await Promise.all([...owned.values()].map(async ({ site, text }) => (await siteOf(site)).owning.owner(text)?.shutdown(nitroWaits * 2 / 3, (names) => {
        console.warn(`[@cwa/nuxt-tiptap] The server stopped before saving what was typed in ${names.join(', ')}${extension ? '; the server that takes the text over saves what the others hold' : ''}.`)
      })))
      await hocuspocus.destroy()
    },
  }
}
