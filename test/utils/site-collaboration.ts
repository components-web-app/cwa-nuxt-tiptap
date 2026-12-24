// The site's own Hocuspocus over real sockets, with windows that sign in by cookie, over the one fake API.
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { WebSocket, WebSocketServer } from 'ws'
import { HocuspocusProvider, HocuspocusProviderWebsocket } from '@hocuspocus/provider'
import type * as Y from 'yjs'
import type { Collaboration } from '../../src/runtime/server/collaboration'
import { createTexts } from '../../src/runtime/server/text/text'
import { readRecords } from '../../src/runtime/co-editing/records'
import type { RecordsView } from '../../src/runtime/co-editing/records'
import { createFakeCwaApi } from './fake-cwa-api'

const realTimeout = globalThis.setTimeout

export const HOST = 'site.test'
export const LIVE = '/_api/component/html_contents/1'
export const TEXT = `${HOST}${LIVE}#html`
export const DRAFT = '/_api/component/html_contents/1-draft'
export const textOf = (iri: string) => `${HOST}${iri}#html`
export const texts = createTexts([])

export function fakeApi(html = '<p>Start</p>', { drafts = false } = {}) {
  return createFakeCwaApi({ iri: LIVE, live: { html, version: 1 }, publishable: drafts, draftIri: (_, made) => made === 1 ? DRAFT : `${DRAFT}-${made}` })
}

export async function serve(collaboration: Collaboration) {
  const http = createServer()
  const sockets = new WebSocketServer({ server: http })
  sockets.on('connection', (socket, request) => {
    const headers = new Headers(Object.entries(request.headers).flatMap(([name, value]): [string, string][] => typeof value === 'string' ? [[name, value]] : []))
    const connection = collaboration.hocuspocus.handleConnection(socket as never, new Request(`http://${HOST}/_cwa/collaboration`, { headers }))
    socket.on('message', data => connection.handleMessage(new Uint8Array(data as Buffer)))
    socket.on('close', (code, reason) => connection.handleClose({ code, reason: reason.toString() } as never))
  })
  await new Promise<void>(resolve => http.listen(0, '127.0.0.1', resolve))
  const url = `ws://127.0.0.1:${(http.address() as AddressInfo).port}`
  const windows: HocuspocusProvider[] = []

  function open(cookie: string, document?: Y.Doc, name = TEXT) {
    const Signed = class extends WebSocket {
      constructor(address: string) {
        super(address, { headers: { 'cookie': cookie, 'x-forwarded-host': HOST } })
      }
    }
    const socket = new HocuspocusProviderWebsocket({ url, WebSocketPolyfill: Signed, maxAttempts: 1 })
    const provider = new HocuspocusProvider({ websocketProvider: socket, name, ...document && { document } })
    provider.attach()
    const window = Object.assign(provider, { heard: [] as string[], views: [] as RecordsView[], records: undefined as RecordsView | undefined, refused: false, closed: undefined as string | undefined })
    provider.on('close', ({ event }: { event?: { reason?: string } }) => window.closed = event?.reason)
    provider.on('stateless', ({ payload }: { payload: string }) => {
      const view = readRecords(payload)
      view ? window.views.push(window.records = view) : window.heard.push(payload)
    })
    provider.on('authenticationFailed', () => window.refused = true)
    windows.push(provider)
    return window
  }

  function follow(cookie: string, first = open(cookie)) {
    const windows = [first]
    const watch = (window: ReturnType<typeof open>) => {
      let to: string | undefined
      window.on('stateless', ({ payload }: { payload: string }) => {
        to = (JSON.parse(payload) as { moved?: string }).moved ?? to
      })
      window.on('close', () => {
        if (to && windows.at(-1) === window) {
          window.destroy()
          window.configuration.websocketProvider.destroy()
          const next = open(cookie, window.document, textOf(to))
          windows.push(next)
          watch(next)
        }
      })
    }
    watch(first)
    return { windows, get now() {
      return windows.at(-1)!
    }, get document() {
      return first.document
    } }
  }

  return {
    open,
    follow,
    async synced(window: HocuspocusProvider) {
      await until(() => window.synced)
    },
    async close(window: HocuspocusProvider) {
      const connections = () => [...collaboration.hocuspocus.documents.values()].reduce((sum, document) => sum + document.getConnectionsCount(), 0)
      const before = connections()
      window.destroy()
      window.configuration.websocketProvider.destroy()
      await until(() => connections() < before)
    },
    async stop() {
      windows.forEach((window) => {
        window.destroy()
        window.configuration.websocketProvider.destroy()
      })
      sockets.close()
      await new Promise(resolve => http.close(resolve))
    },
  }
}

export function type(window: HocuspocusProvider, html: string) {
  texts.replace(window.document, html)
}

export async function until(done: () => boolean, within = 5000) {
  const start = Date.now()
  while (!done()) {
    if (Date.now() - start > within) {
      throw new Error('Timed out')
    }
    await new Promise(resolve => realTimeout(resolve, 20))
  }
}

export function reaches(root: unknown, needle: string, seen = new Set<unknown>()): boolean {
  if (typeof root === 'string') {
    return root.includes(needle)
  }
  if (!root || typeof root !== 'object' || seen.has(root) || ArrayBuffer.isView(root)) {
    return false
  }
  seen.add(root)
  const values = root instanceof Map ? [...root.keys(), ...root.values()] : root instanceof Set ? [...root] : Object.values(root)
  return values.some(value => reaches(value, needle, seen))
}
