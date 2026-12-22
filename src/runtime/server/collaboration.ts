// The site's own Hocuspocus: holds each open text, and saves it as somebody who may still edit it.
import { Hocuspocus } from '@hocuspocus/server'
import { Throttle } from '@hocuspocus/extension-throttle'
import { Logger } from '@hocuspocus/extension-logger'
import type { Document } from '@hocuspocus/server'
import { useNitroApp, useRuntimeConfig } from 'nitropack/runtime'
import type { $Fetch } from 'ofetch'
import { createFieldApi } from './api'
import { createSharedField, statusOf } from './shared-field'
import { createTexts } from './text'
import configs from '#tiptap-server-config'
// @ts-expect-error The app's type-check, reaching this through the site's route types, reads the server's #imports as the app's.
import { createCwaServerFetch } from '#imports'
import { createAccess, RECHECK_MS } from './access'
import { reportedSave } from './reported-save'
import { visitorAddress } from './visitor-address'
import { hostname } from 'node:os'
import { createCollaborationLog } from './collaboration-log'
import { linkServers } from './linked-servers'
import { textFor } from './site-host'
import type { CwaCollaborationRequest } from './site-host'
import { readSharedTextName } from '../co-editing/shared-text'

const REFUSED = [401, 403]
const texts = createTexts(configs)
const ORIGIN = { source: 'local' as const }
const fields = new WeakMap<Document, ReturnType<typeof createSharedField>>()
const retries = new WeakMap<Document, number>()

interface Person { key: string, cookie: string, host: string, iri: string, field: string }

const settings = useRuntimeConfig().cwa as { redisUrl?: string, redisPassword?: string, collaborationLog?: boolean | string } | undefined
const log = createCollaborationLog({ enabled: [true, 'true', '1'].includes(settings?.collaborationLog as never), host: hostname() })
let redis = false

async function siteHeaders(host: string) {
  const request: CwaCollaborationRequest = { host, headers: {} }
  await useNitroApp().hooks.callHook('cwa:collaboration:request', request)
  return request.headers
}

function apiFor(host: string) {
  return createFieldApi(cookie => createCwaServerFetch({ cookie }) as $Fetch, () => siteHeaders(host))
}

function connected() {
  return [...collaboration.documents.values()].flatMap(document => document.getConnections().map(connection => connection.context as Person))
}

function sendAway(key: string) {
  for (const document of collaboration.documents.values()) {
    document.getConnections().filter(connection => connection.context.key === key).forEach(connection => connection.close({ code: 4403, reason: 'Forbidden' }))
  }
}

// Each person is asked about again with their own cookie, for a text they joined, so the API answers for them as it
// did when they joined: refused once they are signed out, no longer an admin or their session has ended.
const access = createAccess<Person>({
  check: ({ cookie, host, iri, field }) => apiFor(host).state(cookie, iri, field),
  refuse: sendAway,
})

function people(document: Document, first?: Person) {
  return [...new Map([first, ...document.getConnections().map(connection => connection.context as Person)].filter(person => person !== undefined).map(person => [person.key, person])).values()]
}

// As the last to type, or anybody else there if the API refuses them, who is then sent away.
async function asSomebody<T>(document: Document, first: Person | undefined, act: (cookie: string) => Promise<T>) {
  let refusal: unknown = new Error('Nobody is there to save as')
  for (const person of people(document, first)) {
    if (!await access.confirm(person)) {
      continue
    }
    try {
      return await act(person.cookie)
    }
    catch (error) {
      if (!REFUSED.includes(statusOf(error)!)) {
        throw error
      }
      refusal = error
      sendAway(person.key)
    }
  }
  throw refusal
}

// Each field on a page connects once over the tab's socket, so an office behind one address opening busy pages
// needs room: 300 a minute is about ten admins reloading a thirty-field page each minute. A ban lasts a minute.
const throttle = new Throttle({
  throttle: 300,
  consideredSeconds: 60,
  banTime: 1,
  getIp: visitorAddress,
})

export const collaboration = new Hocuspocus({
  quiet: true,
  extensions: [throttle, access.extension, ...(import.meta.dev ? [new Logger()] : [])],
  debounce: 500,
  maxDebounce: 2000,
  async onAuthenticate({ requestHeaders, documentName }) {
    const text = textFor(documentName, requestHeaders)
    const cookie = requestHeaders.get('cookie')
    if (!text || !cookie) {
      throw new Error('Refused')
    }
    await apiFor(text.host).state(cookie, text.iri, text.field)
    const person: Person = { key: `${text.host} ${cookie}`, cookie, ...text }
    access.letIn(person)
    return person
  },
  async connected({ documentName }) {
    log('opened', { document: documentName, redis })
  },
  async onDisconnect({ documentName, context }) {
    const { key } = context as Person
    connected().some(person => person.key === key) || access.forget(key)
    log('closed', { document: documentName, redis })
  },
  async afterUnloadDocument({ documentName }) {
    access.forgetText(documentName)
    log('unloaded', { document: documentName, held: access.size() })
  },
  async onChange({ documentName, context }) {
    context?.key && access.changedBy(documentName, context as Person)
  },
  async onLoadDocument({ document, documentName, context }) {
    const { host, iri, field } = readSharedTextName(documentName)!
    const shared = createSharedField(document, iri, field, apiFor(host), texts, ORIGIN, {
      refused: status => log('refused', { document: documentName, status, then: 'merged and retried' }),
      outside: () => log('outside-change', { document: documentName }),
    })
    await shared.load((context as Person).cookie)
    fields.set(document, shared)
  },
  async onStoreDocument(payload) {
    const { document, lastContext } = payload
    log('saving', { document: document.name })
    try {
      await access.confirmChanges(document.name)
      const saved = await reportedSave(message => document.broadcastStateless(message), () => asSomebody(document, lastContext as Person | undefined, cookie => fields.get(document)!.save(cookie)))
      log('saved', { document: document.name, version: saved._metadata?.version })
      retries.delete(document)
    }
    catch (error) {
      const tries = (retries.get(document) ?? 0) + 1
      retries.set(document, tries)
      log('failed', { document: document.name, status: statusOf(error) ?? 0, tries })
      setTimeout(() => {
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
      collaboration.storeDocumentHooks(document, { instance: collaboration, clientsCount: document.getConnectionsCount(), document, lastContext: connection.context, lastTransactionOrigin: ORIGIN, documentName: document.name }, true)
    }
  },
})

export const linked = linkServers(collaboration, settings ?? {}, {
  warn: (message) => {
    console.warn(`[@cwa/nuxt-tiptap] ${message}`)
    log(message.startsWith('Redis is back') ? 'redis-back' : 'redis-lost')
  },
  retryStore: ({ documentName, document }) => {
    const loaded = collaboration.documents.get(documentName)
    loaded === document && collaboration.storeDocumentHooks(loaded, { instance: collaboration, clientsCount: loaded.getConnectionsCount(), document: loaded, documentName: loaded.name, lastContext: loaded.getConnections()[0]?.context, lastTransactionOrigin: ORIGIN }, true)
  },
}).then((on) => {
  redis = on
  on && log('redis-on')
}, (error) => {
  console.warn('[@cwa/nuxt-tiptap] Redis could not be set up; each server carries on alone.', (error as Error).message)
})

setInterval(() => {
  access.recheck(connected())
}, RECHECK_MS / 3).unref()
