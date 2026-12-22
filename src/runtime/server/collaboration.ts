// Makes the site's own Hocuspocus: holds each open text, and saves it as somebody who may still edit it.
import { Hocuspocus } from '@hocuspocus/server'
import { Logger } from '@hocuspocus/extension-logger'
import type { Document } from '@hocuspocus/server'
import { useNitroApp, useRuntimeConfig } from '#imports'
import type { $Fetch } from 'ofetch'
import { createFieldApi } from './saving/api'
import { createSharedField, retried, statusOf } from './text/shared-field'
import { createTexts } from './text/text'
import configs from '#tiptap-server-config'
import { createCwaServerFetch } from '@cwa/nuxt/server'
import { createAccess, RECHECK_MS } from './access/access'
import { reportedSave } from './saving/reported-save'
import { NobodyToSaveAs, saveAs } from './saving/save-as'
import { createWaitingSaves } from './saving/waiting-saves'
import { createStopping } from './saving/stopping'
import { createJoinThrottle } from './access/join-throttle'
import { hostname } from 'node:os'
import { collaborationLogOn, createCollaborationLog } from './collaboration-log'
import { linkServers } from './linking/linked-servers'
import { textFor } from './access/site-host'
import type { CwaCollaborationRequest } from './access/site-host'
import { readSharedTextName } from '../co-editing/shared-text'
import { refuse } from './access/refuse'
import { guardServerRecords } from './text/server-records'

interface Person { key: string, cookie: string, host: string, iri: string, field: string }

export type Collaboration = ReturnType<typeof createCollaboration>

export function createCollaboration() {
  const texts = createTexts(configs)
  const ORIGIN = { source: 'local' as const }
  const fields = new WeakMap<Document, ReturnType<typeof createSharedField>>()
  const retries = new WeakMap<Document, number>()
  const reasons = new WeakMap<Document, string>()

  const stopping = createStopping<Document>({ name: document => document.name, unsaved: document => !!fields.get(document)?.unsaved() })
  const settings = useRuntimeConfig().cwa
  const log = createCollaborationLog({ enabled: collaborationLogOn(settings?.collaborationLog), host: hostname() })
  let redis = false
  let catchUp: ((name: string, doc: Document) => Promise<number[]>) | undefined

  async function siteHeaders(host: string) {
    const request: CwaCollaborationRequest = { host, headers: {} }
    await useNitroApp().hooks.callHook('cwa:collaboration:request', request)
    return request.headers
  }

  function apiFor(host: string) {
    return createFieldApi(cookie => createCwaServerFetch({ cookie }) as $Fetch, () => siteHeaders(host))
  }

  function connected(): Person[] {
    return [...collaboration.documents.values()].flatMap(document => document.getConnections().map(connection => connection.context as Person))
  }

  function sendAway(key: string) {
    for (const document of collaboration.documents.values()) {
      document.getConnections().filter(connection => connection.context.key === key).forEach(refuse)
    }
  }

  // Each person is asked about again with their own cookie, for a text they joined, so the API answers for them as it
  // did when they joined: refused once they are signed out, no longer an admin or their session has ended.
  const access = createAccess<Person>({
    check: ({ cookie, host, iri, field }) => apiFor(host).state(cookie, iri, field),
    refuse: sendAway,
  })

  function here(document: Document) {
    return document.getConnections().map(connection => connection.context as Person)
  }

  function asSomebody<T>(document: Document, last: Partial<Person> | undefined, act: (cookie: string) => Promise<T>, report = <R>(save: () => Promise<R>) => save()) {
    return saveAs(here(document), last, { confirm: person => access.confirm(person), ask: person => access.ask(person), sendAway, report }, act)
  }

  function storeAs(document: Document, lastContext: unknown) {
    collaboration.storeDocumentHooks(document, { instance: collaboration, clientsCount: document.getConnectionsCount(), document, documentName: document.name, lastContext, lastTransactionOrigin: ORIGIN }, true)
  }

  // A save with nobody to go out as and something unsaved waits for the next person to join, and is let go once a change, such as a linked server's save, leaves nothing unsaved, or if nobody joins.
  const waiting = createWaitingSaves<Document, Person>({
    unsaved: document => !!fields.get(document)?.unsaved(),
    save: storeAs,
    drop: (document) => {
      collaboration.documents.get(document.name) === document && !document.getConnectionsCount() && collaboration.unloadDocument(document)
    },
  })

  // Each field on a page joins once over the tab's socket, so an office behind one address whose admins were signed
  // out needs room: 300 failed joins a minute is about ten of them reloading a thirty-field page each minute.
  const joins = createJoinThrottle({ limit: 300, windowMs: 60_000 })

  const collaboration = new Hocuspocus({
    quiet: true,
    extensions: [guardServerRecords(), access.extension, ...(import.meta.dev ? [new Logger()] : [])],
    debounce: 500,
    maxDebounce: 2000,
    async onAuthenticate({ requestHeaders, documentName, context }) {
      const text = textFor(documentName, requestHeaders)
      const cookie = requestHeaders.get('cookie')
      const key = `${text?.host} ${cookie}`
      try {
        return await joins.join((context as { address: string }).address, async () => {
          if (!text || !cookie) {
            throw new Error('Refused')
          }
          await apiFor(text.host).state(cookie, text.iri, text.field)
          const person: Person = { key, cookie, ...text }
          access.letIn(person)
          return person
        }, connected().some(person => person.key === key))
      }
      catch (error) {
        const cause = (error as Error).cause
        log('refused', { document: documentName, status: statusOf(cause), then: cause ? 'not let in' : 'not let in after too many failed joins from its address' })
        throw error
      }
    },
    async connected({ documentName, context }) {
      log('opened', { document: documentName, redis })
      const document = collaboration.documents.get(documentName)
      document && waiting.joined(document, context as Person)
    },
    async onDisconnect({ documentName, context }) {
      const { key } = context as Person
      connected().some(person => person.key === key) || access.forget(key)
      log('closed', { document: documentName, redis })
    },
    async beforeUnloadDocument({ documentName }) {
      const document = collaboration.documents.get(documentName)
      document && waiting.forget(document)
      document && collaboration.isShuttingDown && stopping.unloading(document)
    },
    async afterUnloadDocument({ documentName }) {
      access.forgetText(documentName)
      log('unloaded', { document: documentName, held: access.size() })
    },
    async onChange({ document, documentName, context }) {
      context?.key && access.changedBy(documentName, context as Person)
      waiting.changed(document)
    },
    async onLoadDocument({ document, documentName, context }) {
      const { host, iri, field } = readSharedTextName(documentName)!
      const shared = createSharedField(document, iri, field, apiFor(host), texts, ORIGIN, {
        refused: status => log('refused', { document: documentName, status, then: 'read again and retried' }),
        outside: () => log('outside-change', { document: documentName }),
        windows: () => [...document.awareness.getStates().keys()],
        catchUp: async () => await catchUp?.(documentName, document) ?? [],
      })
      await shared.load((context as Person).cookie)
      fields.set(document, shared)
    },
    async onStoreDocument(payload) {
      const { document, lastContext } = payload
      log('saving', { document: document.name })
      try {
        await access.confirmChanges(document.name)
        const saved = await asSomebody(document, lastContext as Partial<Person> | undefined, cookie => fields.get(document)!.save(cookie), save => reportedSave(message => document.broadcastStateless(message), save))
        log('saved', { document: document.name, version: saved._metadata?.version })
        retries.delete(document)
        reasons.delete(document)
      }
      catch (error) {
        if (error instanceof NobodyToSaveAs) {
          retries.delete(document)
          if (!waiting.wait(document)) {
            log('unchanged', { document: document.name })
            return
          }
          log('waiting', { document: document.name })
          throw error
        }
        const tries = (retries.get(document) ?? 0) + 1
        retries.set(document, tries)
        const reason = (error as { reason?: string }).reason
        log('failed', { document: document.name, status: statusOf(error) ?? 0, tries, reason: reason !== reasons.get(document) ? reason : undefined })
        reason && reasons.set(document, reason)
        retried(error) && setTimeout(() => {
          !collaboration.isShuttingDown && collaboration.documents.get(document.name) === document && collaboration.storeDocumentHooks(document, payload, true)
        }, Math.min(500 * 2 ** tries, 15_000)).unref()
        throw error
      }
    },
    async onStateless({ payload, document, connection }) {
      if (payload === 'refresh') {
        await document.saveMutex.runExclusive(() => asSomebody(document, connection.context as Person, cookie => fields.get(document)!.refresh(cookie)))
      }
      else if (payload === 'flush') {
        storeAs(document, connection.context)
      }
      else {
        const { keep } = JSON.parse(payload) as { keep?: string }
        const kept = keep && await document.saveMutex.runExclusive(() => asSomebody(document, connection.context as Person, cookie => fields.get(document)!.keepMine(cookie, keep, { source: 'local', context: connection.context })))
        kept && log('outside-kept', { document: document.name })
      }
    },
  })

  const linked = linkServers(collaboration, settings ?? {}, {
    warn: (message) => {
      console.warn(`[@cwa/nuxt-tiptap] ${message}`)
      log(message.startsWith('Redis is back') ? 'redis-back' : 'redis-lost')
    },
    retryStore: ({ documentName, document }) => {
      const loaded = collaboration.documents.get(documentName)
      loaded === document && storeAs(loaded, loaded.getConnections()[0]?.context)
    },
  }).then((on) => {
    redis = !!on
    catchUp = on
    on && log('redis-on')
  }, (error) => {
    console.warn('[@cwa/nuxt-tiptap] Redis could not be set up; each server carries on alone.', (error as Error).message)
  })

  const rechecks = setInterval(() => {
    access.recheck(connected())
  }, RECHECK_MS / 3)
  rechecks.unref()

  return {
    hocuspocus: collaboration,
    linked,
    async stop() {
      clearInterval(rechecks)
      const nitroWaits = Number.parseInt(process.env.NITRO_SHUTDOWN_TIMEOUT || '', 10) || 30_000
      await stopping.stop(() => collaboration.destroy(), () => [...collaboration.documents.values()], nitroWaits * 2 / 3, (names) => {
        console.warn(`[@cwa/nuxt-tiptap] The server stopped before saving what was typed in ${names.join(', ')}${redis ? '; a linked server where someone still edits a text saves it' : ''}.`)
      })
    },
  }
}
