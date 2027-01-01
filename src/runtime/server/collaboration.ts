// Sets up the site's own Hocuspocus for co-editing: linked to the other servers through Redis, an editor ID and its grant issued to whoever the API names as a user, answered with that user, or, refused by the API, told to its site's relay, each window's session let in once by the join guard and by its cookie with the IDs its grants name and the fresh one claimed, or, refused by the API, told to its site's relay, each update taken only if it applies whole under those IDs and its awareness only for them, named as its user, loaded, joined, heard and let go by the hooks, its access checked again while it stays, its unsaved typing taken out and its session closed to join again when the API cannot confirm it, and an admin's plain request to start or finish an action, as the user the API names them.
import type { KeyObject } from 'node:crypto'
import { randomUUID } from 'node:crypto'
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
import type { Text } from './owner/names'
import type { EntryAnswer, OpRequest } from './operations/entry'
import { createAccess, RECHECK_MS, personKey } from './access/access'
import { createJoinThrottle } from './access/join-throttle'
import { createTextAccess, isRefusal, refusedByApi } from './access/text-of'
import { guardAwareness } from './access/awareness-guard'
import { createGrants, newClientId } from './access/grants'
import { rememberedGen } from './owner/present'
import type { Issued } from '../co-editing/shared-text'
import { linkServers } from './linking/linked-servers'
import { createLoneRedis } from './linking/lone-redis'
import { collaborationLogOn, createCollaborationLog } from './collaboration-log'
import { createSites } from './collaboration-site'
import { createSessions } from './hooks/sessions'
import type { Person } from './hooks/sessions'
import { createJoinGuard } from './hooks/join-guard'
import { createAuth } from './hooks/auth'
import { createLoad } from './hooks/load'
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

export async function createCollaboration(secret: string, contributorsKey?: KeyObject) {
  const texts = createTexts(configs)
  const blobs = createStateBlobs(secret)
  const grants = createGrants(secret)
  const server = randomUUID()
  const settings = useRuntimeConfig().cwa
  const log = createCollaborationLog({ enabled: collaborationLogOn(settings?.collaborationLog), host: hostname() })
  const sessions = createSessions()

  const linked = await linkServers(settings ?? {}, {
    warn: (message) => {
      console.warn(`[@cwa/nuxt-tiptap] ${message}`)
      log(message.startsWith('Redis is back') ? 'redis-back' : 'redis-lost')
    },
    lost: () => sites.all().forEach(site => site.then(({ owning }) => owning.relay.lost(), () => {})),
    isLoaded: (name, document) => hocuspocus.documents.get(name) === document,
  }).catch((error) => {
    console.warn('[@cwa/nuxt-tiptap] Redis could not be set up; this server carries on alone.', (error as Error).message)
    return undefined
  })
  const { redis, subscriber, extension }: Awaited<ReturnType<typeof linkServers>> = linked ?? createLoneRedis()

  const sites = createSites({ server, redis, subscriber, lone: !extension, clock, texts, blobs, log, sessions, contributorsKey, allowed: async (conn) => {
    const who = sessions.person(conn)
    return who ? access.confirm(who, true) : true
  }, hocuspocus: () => hocuspocus })
  const relayOf = async (name: string) => {
    const site = await sites.of(name)
    return { relay: site.owning.relay, fetch: site.fetch }
  }
  const textAccess = createTextAccess(async site => (await sites.of(site)).fetch)
  const turnAway = (text: Text, person: string) => sites.of(text.site).then(({ owning }) => owning.relay.barred(text, person), () => {})

  function sendAway(key: string) {
    return Promise.all(sessions.people().filter(person => person.key === key).map(async (person) => {
      const connection = sessions.connection(person.id)
      ;(await sites.of(person.site)).owning.relay.refuse(person.id, { text: person.text, person: person.key })
      connection && sessions.close(person.id, 'refused')
    }))
  }

  function closeUnconfirmed(key: string) {
    return Promise.all(sessions.people().filter(person => person.key === key).map(async person => (await sites.of(person.site)).owning.relay.unconfirmed(person.id)))
  }

  const access = createAccess<Person>({
    async check({ site, cookie, iri, text }) {
      const status = await textAccess.allowedStatus(site, cookie, iri, text.field)
      if (status !== 200) {
        throw Object.assign(new Error('Refused'), { status })
      }
    },
    refuse: sendAway,
    unconfirmed: closeUnconfirmed,
    failed: error => console.warn('[@cwa/nuxt-tiptap] Taking out the typing of someone no longer let in failed; it is tried again at their next check.', (error as Error).message),
  })

  // Each field on a page joins once over the tab's socket, so an office behind one address whose admins were signed
  // out needs room: 300 failed joins a minute is about ten of them reloading a thirty-field page each minute.
  const joins = createJoinThrottle({ limit: 300, windowMs: 60_000 })
  const guard = createJoinGuard({ redis })
  const known = (key: string) => sessions.people().some(person => person.key === key)

  const hocuspocus: Hocuspocus = new Hocuspocus({
    quiet: true,
    yDocOptions: { gc: false, gcFilter: () => true },
    extensions: [guard.extension, limitMessages(), access.extension, guardUpdates(), guardAwareness(), ...(extension ? [extension] : []), ...(import.meta.dev ? [new Logger() as Extension] : [])],
    ...storeNothing,
    onAuthenticate: createAuth({ textAccess, joins, letIn: person => access.letIn(person), known, log, grants, claim: id => sessions.claim(id), refused: turnAway }),
    onLoadDocument: createLoad({ server, clock, blobs, remembered: text => rememberedGen(redis, text), siteOf: relayOf }),
    connected: createJoin({ refusal: guard.refusal, sessions, siteOf: relayOf, log }),
    onDisconnect: createLeave({ sessions, siteOf: relayOf, forget: key => access.forget(key), log }),
    onStateless: createStateless(),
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
    async issue({ site, cookie, iri, field, gen, address }: { site: string, cookie: string, iri: string, field: string, gen: number, address: string }): Promise<Issued & { user: string } | 'refused' | 'unreachable'> {
      try {
        const user = await joins.join(address, () => textAccess.userOf(site, cookie), known(personKey(site, cookie)))
        return { ...grants.issue({ site, iri, field, gen, user }, clock.now(), newClientId()), user }
      }
      catch (error) {
        refusedByApi(error) && turnAway({ site, iri, field }, personKey(site, cookie))
        return isRefusal(error) ? 'refused' : 'unreachable'
      }
    },
    async operate({ site, cookie, iri, field, body, closed }: OpRequest & { site: string, cookie: string, closed: Promise<unknown> }): Promise<EntryAnswer> {
      const [known, user] = await Promise.all([textAccess.textOf(site, cookie, iri, field).catch(() => undefined), textAccess.userOf(site, cookie).catch(() => undefined)])
      if (!known || !user) {
        return { fail: 'refused' }
      }
      return (await sites.of(site)).entry.handle({ text: known.text, iri, cookie, user, body, closed })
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
