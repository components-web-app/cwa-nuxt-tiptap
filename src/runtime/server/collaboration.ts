// Sets up the site's own Hocuspocus for co-editing: linked to the other servers through Redis, each window's session let in once by the join guard and by its cookie on a gen its text may be at, with its editor IDs claimed for its user, each update taken only if it applies whole under IDs its user owns and its awareness only for those IDs, named as that user, loaded, joined, heard and let go by the hooks, its access checked again while it stays, and an admin's plain request to start or finish an action.
import { randomUUID } from 'node:crypto'
import type * as Y from 'yjs'
import { hostname } from 'node:os'
import { Hocuspocus } from '@hocuspocus/server'
import type { Extension } from '@hocuspocus/server'
import { Logger } from '@hocuspocus/extension-logger'
import { useRuntimeConfig } from '#imports'
import configs from '#tiptap-server-config'
import { createTexts } from './text/text'
import { createStateBlobs } from './text/state-blob'
import { limitMessages } from './text/message-limit'
import { guardUpdates } from './text/update-guard'
import { storeNothing } from './owner/hocuspocus'
import type { Clock } from './owner/ports'
import type { EntryAnswer, OpRequest } from './operations/entry'
import { createAccess, RECHECK_MS } from './access/access'
import { createJoinThrottle } from './access/join-throttle'
import { createTextAccess } from './access/text-of'
import { createAuthors } from './access/authors'
import { guardAwareness } from './access/awareness-guard'
import { namesOf } from './owner/names'
import { rowAuthors } from './owner/row-authors'
import { rememberedGen } from './owner/present'
import { genOf } from './relay/lineage'
import { linkServers } from './linking/linked-servers'
import { createLoneRedis } from './linking/lone-redis'
import { collaborationLogOn, createCollaborationLog } from './collaboration-log'
import { createSites } from './collaboration-site'
import { createSessions } from './hooks/sessions'
import type { Person } from './hooks/sessions'
import { createJoinGuard } from './hooks/join-guard'
import { createAuth } from './hooks/auth'
import { createLoad, newestGen } from './hooks/load'
import { createJoin } from './hooks/join'
import { createLeave } from './hooks/leave'
import { createStateless } from './hooks/stateless'

export const clock: Clock = {
  now: Date.now,
  after(ms, run) {
    const timer = setTimeout(run, ms)
    timer.unref?.()
    return () => clearTimeout(timer)
  },
}

export type Collaboration = Awaited<ReturnType<typeof createCollaboration>>

export async function createCollaboration(secret: string) {
  const texts = createTexts(configs)
  const blobs = createStateBlobs(secret)
  const server = randomUUID()
  const settings = useRuntimeConfig().cwa
  const log = createCollaborationLog({ enabled: collaborationLogOn(settings?.collaborationLog), host: hostname() })
  const sessions = createSessions()

  const linked = await linkServers(settings ?? {}, {
    warn: (message) => {
      console.warn(`[@cwa/nuxt-tiptap] ${message}`)
      const back = message.startsWith('Redis is back')
      log(back ? 'redis-back' : 'redis-lost')
      back && sites.owned().forEach(async ({ site, text }) => (await sites.of(site)).owning.owner(text)?.reseed().catch(() => {}))
    },
    lost: () => sites.all().forEach(site => site.then(({ owning }) => owning.relay.lost(), () => {})),
    isLoaded: (name, document) => hocuspocus.documents.get(name) === document,
  }).catch((error) => {
    console.warn('[@cwa/nuxt-tiptap] Redis could not be set up; this server carries on alone.', (error as Error).message)
    return undefined
  })
  const { redis, subscriber, extension }: Awaited<ReturnType<typeof linkServers>> = linked ?? createLoneRedis()

  const sites = createSites({ server, redis, subscriber, lone: !extension, clock, texts, blobs, log, sessions, allowed: async (conn) => {
    const who = sessions.person(conn)
    return who ? access.confirm(who, true) : true
  }, hocuspocus: () => hocuspocus })
  const relayOf = async (name: string) => {
    const site = await sites.of(name)
    return { relay: site.owning.relay, fetch: site.fetch }
  }
  const textAccess = createTextAccess(async site => (await sites.of(site)).fetch)

  function sendAway(key: string) {
    sessions.people().filter(person => person.key === key).forEach(async (person) => {
      const connection = sessions.connection(person.id)
      ;(await sites.of(person.site)).owning.relay.refuse(person.id)
      connection && sessions.close(person.id, 'refused')
    })
  }

  const access = createAccess<Person>({
    async check({ site, cookie, iri, text }) {
      const status = await textAccess.allowedStatus(site, cookie, iri, text.field)
      if (status !== 200) {
        throw Object.assign(new Error('Refused'), { status })
      }
    },
    refuse: sendAway,
  })

  // Each field on a page joins once over the tab's socket, so an office behind one address whose admins were signed
  // out needs room: 300 failed joins a minute is about ten of them reloading a thirty-field page each minute.
  const joins = createJoinThrottle({ limit: 300, windowMs: 60_000 })
  const guard = createJoinGuard({ redis })
  const authorsOf = (person: Person) => createAuthors({ redis, key: namesOf(person.text).authors(genOf(person.room)) })
  const seeded = new WeakMap<Y.Doc, Map<number, string>>()
  async function claim(person: Person, ids: number[]) {
    person.won = await authorsOf(person).take(ids, person.user)
    return !!person.won
  }

  const hocuspocus: Hocuspocus = new Hocuspocus({
    quiet: true,
    yDocOptions: { gc: false, gcFilter: () => true },
    extensions: [guard.extension, limitMessages(), access.extension, guardUpdates({ authorsOf, seeded: doc => seeded.get(doc) }), guardAwareness({ authorsOf }), ...(extension ? [extension] : []), ...(import.meta.dev ? [new Logger() as Extension] : [])],
    ...storeNothing,
    onAuthenticate: createAuth({ textAccess, joins, letIn: person => access.letIn(person), known: key => sessions.people().some(person => person.key === key), log, claim, newestGen: async person => newestGen(person, { fetch: (await sites.of(person.site)).fetch, blobs, remembered: text => rememberedGen(redis, text) }) }),
    onLoadDocument: createLoad({ server, clock, blobs, owners: (text, gen) => rowAuthors({ redis, text })(gen), remembered: text => rememberedGen(redis, text), seeded: (doc, named) => seeded.set(doc, named), siteOf: relayOf }),
    connected: createJoin({ refusal: guard.refusal, sessions, siteOf: relayOf, log }),
    onDisconnect: createLeave({ sessions, siteOf: relayOf, forget: key => access.forget(key), log }),
    onStateless: createStateless({ siteOf: relayOf }),
    async afterUnloadDocument({ documentName }) {
      log('unloaded', { document: documentName })
    },
  })

  const rechecks = setInterval(() => {
    access.recheck(sessions.people())
  }, RECHECK_MS / 3)
  rechecks.unref()

  return {
    hocuspocus,
    async operate({ site, cookie, iri, field, body, closed }: OpRequest & { site: string, cookie: string, closed: Promise<unknown> }): Promise<EntryAnswer> {
      const known = await textAccess.textOf(site, cookie, iri, field).catch(() => undefined)
      if (!known) {
        return { fail: 'refused' }
      }
      return (await sites.of(site)).entry.handle({ text: known.text, iri, cookie, body, closed })
    },
    async stop() {
      clearInterval(rechecks)
      const nitroWaits = Number.parseInt(process.env.NITRO_SHUTDOWN_TIMEOUT || '', 10) || 30_000
      await Promise.all(sites.owned().map(async ({ site, text }) => (await sites.of(site)).owning.owner(text)?.shutdown(nitroWaits * 2 / 3, (names) => {
        console.warn(`[@cwa/nuxt-tiptap] The server stopped before saving what was typed in ${names.join(', ')}${extension ? '; the server that takes the text over saves what the others hold' : ''}.`)
      })))
      await hocuspocus.destroy()
    },
  }
}
