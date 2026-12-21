// The site's own Hocuspocus: holds each open text, and saves it as somebody who may still edit it.
import { Hocuspocus } from '@hocuspocus/server'
import type { Document } from '@hocuspocus/server'
import { useRuntimeConfig } from 'nitropack/runtime'
import { createFieldApi } from './api'
import { createSharedField, statusOf } from './shared-field'
import { createTexts } from './text'
import configs from '#cwa-tiptap-server-config'

const NAME = /^(\/[\w/-]+)#(\w+)$/
const REFUSED = [401, 403]
const texts = createTexts(configs)
const ORIGIN = { source: 'local' as const }
const fields = new WeakMap<Document, ReturnType<typeof createSharedField>>()
const retries = new WeakMap<Document, number>()
let api: ReturnType<typeof createFieldApi> | undefined

function fieldApi() {
  return api ??= createFieldApi((useRuntimeConfig().public.cwa as { apiUrl: string }).apiUrl)
}

function cookies(document: Document, first?: string) {
  return [...new Set([first, ...document.getConnections().map(connection => connection.context.cookie as string)])].filter(cookie => cookie !== undefined)
}

// As the last to type, or anybody else there if the API refuses them, who is then sent away.
async function asSomebody<T>(document: Document, first: string | undefined, act: (cookie: string) => Promise<T>) {
  let refusal: unknown = new Error('Nobody is there to save as')
  for (const cookie of cookies(document, first)) {
    try {
      return await act(cookie)
    }
    catch (error) {
      if (!REFUSED.includes(statusOf(error)!)) {
        throw error
      }
      refusal = error
      document.getConnections().filter(connection => connection.context.cookie === cookie).forEach(connection => connection.close({ code: 4403, reason: 'Forbidden' }))
    }
  }
  throw refusal
}

export const collaboration = new Hocuspocus({
  quiet: true,
  debounce: 500,
  maxDebounce: 2000,
  async onAuthenticate({ requestHeaders, documentName }) {
    const [, iri, field] = NAME.exec(documentName) ?? []
    const cookie = requestHeaders.get('cookie')
    if (!iri || !field || !cookie) {
      throw new Error('Refused')
    }
    await fieldApi().state(cookie, iri, field)
    return { cookie }
  },
  async onLoadDocument({ document, documentName, context }) {
    const [, iri, field] = NAME.exec(documentName)!
    const shared = createSharedField(document, iri!, field!, fieldApi(), texts, ORIGIN)
    await shared.load(context.cookie)
    fields.set(document, shared)
  },
  async onStoreDocument(payload) {
    const { document, lastContext } = payload
    try {
      const saved = await asSomebody(document, lastContext?.cookie, cookie => fields.get(document)!.save(cookie))
      retries.delete(document)
      document.broadcastStateless(JSON.stringify({ saved }))
    }
    catch (error) {
      const tries = (retries.get(document) ?? 0) + 1
      retries.set(document, tries)
      document.broadcastStateless(JSON.stringify({ failed: statusOf(error) ?? 0 }))
      setTimeout(() => {
        !collaboration.isShuttingDown && collaboration.documents.get(document.name) === document && collaboration.storeDocumentHooks(document, payload, true)
      }, Math.min(500 * 2 ** tries, 15_000)).unref()
      throw error
    }
  },
  async onStateless({ payload, document, connection }) {
    if (payload === 'refresh') {
      await document.saveMutex.runExclusive(() => asSomebody(document, connection.context.cookie, cookie => fields.get(document)!.refresh(cookie)))
    }
    else if (payload === 'flush') {
      collaboration.storeDocumentHooks(document, { instance: collaboration, clientsCount: document.getConnectionsCount(), document, lastContext: connection.context, lastTransactionOrigin: ORIGIN, documentName: document.name }, true)
    }
  },
})
