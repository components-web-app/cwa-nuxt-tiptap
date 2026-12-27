// The site's own Hocuspocus over real sockets, with windows that sign in by cookie and name their editor IDs as the browser does, over the one fake API through the module's server fetch.
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { WebSocket, WebSocketServer } from 'ws'
import { HocuspocusProvider, HocuspocusProviderWebsocket } from '@hocuspocus/provider'
import type * as Y from 'yjs'
import type { Collaboration } from '../../src/runtime/server/collaboration'
import { decodeMessage } from '../../src/runtime/co-editing/protocol'
import type { Messages } from '../../src/runtime/co-editing/protocol'
import { createTexts } from '../../src/runtime/server/text/text'
import { createFakeCwaApi } from './fake-cwa-api'
import type { FakeCwaApi } from './fake-cwa-api'

const realTimeout = globalThis.setTimeout

export const HOST = 'site.test'
export const LIVE = '/_api/component/html_contents/1'
export const roomOf = (iri = LIVE, gen = 0) => `${HOST}${iri}#html@${gen}`
export const texts = createTexts([])

export function fakeApi(html = '<p>Start</p>') {
  return createFakeCwaApi({ iri: LIVE, live: { html, version: 1 }, publishable: false })
}

export function serverFetchOver(fake: () => FakeCwaApi) {
  return ({ cookie }: { cookie: string }) => ({
    async raw(path: string, { method = 'GET', headers = {}, query = {}, body }: { method?: string, headers?: Record<string, string>, query?: Record<string, string>, body?: unknown }) {
      try {
        const data = structuredClone(fake().handle(cookie, path, { method, headers, query, body: structuredClone(body) } as never)) as { _metadata?: { version?: number } } | undefined
        const version = data?._metadata?.version
        return { status: method === 'POST' ? 201 : 200, headers: new Headers(version === undefined ? {} : { etag: `"${version}"` }), _data: data }
      }
      catch (error) {
        const { statusCode, data } = error as { statusCode?: number, data?: unknown }
        if (!statusCode) {
          throw error
        }
        return { status: statusCode, headers: new Headers(), _data: data }
      }
    },
  })
}

export async function serve(collaboration: Collaboration) {
  const http = createServer()
  const sockets = new WebSocketServer({ server: http })
  sockets.on('connection', (socket, request) => {
    const headers = new Headers(Object.entries(request.headers).flatMap(([name, value]): [string, string][] => typeof value === 'string' ? [[name, value]] : []))
    const connection = collaboration.hocuspocus.handleConnection(socket as never, new Request(`http://${HOST}/_cwa/collaboration`, { headers }), { address: '127.0.0.1' })
    socket.on('message', data => connection.handleMessage(new Uint8Array(data as Buffer)))
    socket.on('close', (code, reason) => connection.handleClose({ code, reason: reason.toString() } as never))
  })
  await new Promise<void>(resolve => http.listen(0, '127.0.0.1', resolve))
  const url = `ws://127.0.0.1:${(http.address() as AddressInfo).port}`
  const windows: HocuspocusProvider[] = []

  function open(cookie: string, { name = roomOf(), host = HOST, document, socket: shared, ids = [] }: { name?: string, host?: string, document?: Y.Doc, socket?: HocuspocusProvider, ids?: number[] } = {}) {
    const Signed = class extends WebSocket {
      constructor(address: string) {
        super(address, { headers: { 'cookie': cookie, 'x-forwarded-host': host } })
      }
    }
    const socket = shared?.configuration.websocketProvider ?? new HocuspocusProviderWebsocket({ url, WebSocketPolyfill: Signed, maxAttempts: 1 })
    const provider: HocuspocusProvider = new HocuspocusProvider({ websocketProvider: socket, name, sessionAwareness: true, token: () => [provider.document.clientID, ...ids].join(','), ...document && { document } })
    provider.attach()
    const window = Object.assign(provider, { heard: [] as string[], told: [] as Messages['toWindow'][], refused: false, refusedWith: undefined as string | undefined, closedWith: undefined as string | undefined })
    provider.on('close', ({ event }: { event?: { reason?: string } }) => window.closedWith ??= event?.reason)
    provider.on('stateless', ({ payload }: { payload: string }) => {
      const message = decodeMessage('toWindow', payload)
      message ? window.told.push(message) : window.heard.push(payload)
    })
    provider.on('authenticationFailed', ({ reason }: { reason: string }) => {
      window.refused = true
      window.refusedWith ??= reason
    })
    windows.push(provider)
    return window
  }

  return {
    open,
    async synced(window: HocuspocusProvider) {
      await until(() => window.synced)
    },
    async close(window: HocuspocusProvider) {
      window.destroy()
      window.configuration.websocketProvider.destroy()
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

export async function until(done: () => boolean, within = 8000) {
  const start = Date.now()
  while (!done()) {
    if (Date.now() - start > within) {
      throw new Error('Timed out')
    }
    await new Promise(resolve => realTimeout(resolve, 20))
  }
}
