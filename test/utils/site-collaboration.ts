// The site's own Hocuspocus over real sockets, with windows that sign in by cookie and a fake API that records whose cookie each request carried.
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { WebSocket, WebSocketServer } from 'ws'
import { HocuspocusProvider, HocuspocusProviderWebsocket } from '@hocuspocus/provider'
import type { Collaboration } from '../../src/runtime/server/collaboration'
import { createTexts } from '../../src/runtime/server/text/text'
import { readRecords } from '../../src/runtime/co-editing/records'
import type { RecordsView } from '../../src/runtime/co-editing/records'
import { httpError } from './http-error'

export const HOST = 'site.test'
export const LIVE = '/_api/component/html_contents/1'
export const TEXT = `${HOST}${LIVE}#html`
export const DRAFT = '/_api/component/html_contents/1-draft'
const STATE = '/_api/_/collaboration_states/1'
export const texts = createTexts([])

export interface Request { cookie: string, method: string, request: string }

export function fakeApi(html = '<p>Start</p>', { drafts = false } = {}) {
  const api = {
    live: { html, version: 1 },
    draft: undefined as undefined | { html: string, version: number },
    state: undefined as undefined | { state: string, htmlHash: string, version: number },
    requests: [] as Request[],
    refuse: {} as Record<string, { writes?: number, all?: number }>,
    down: false,
    servesLive: false,
    draftIri: DRAFT,
    publish() {
      api.live = { html: api.draft!.html, version: api.live.version + 1 }
      api.draft = undefined
      api.draftIri = `${DRAFT}-${api.live.version}`
    },
  }
  const liveItem = () => ({ '@id': LIVE, 'html': api.live.html, '_metadata': { version: api.live.version } })
  const item = () => api.draft ? { '@id': api.draftIri, 'html': api.draft.html, 'publishedResource': LIVE, '_metadata': { version: api.draft.version } } : { '@id': LIVE, 'html': api.live.html, '_metadata': { version: api.live.version } }
  const stateItem = () => api.state && { '@id': STATE, 'state': api.state.state, 'htmlHash': api.state.htmlHash, '_metadata': { version: api.state.version } }
  const fetchFor = (cookie: string) => async (asked: string, { method = 'GET', body, headers = {} }: { method?: string, body?: Record<string, unknown>, headers?: Record<string, string> } = {}) => {
    const request = drafts && asked === LIVE && api.draft && method !== 'GET' ? api.draftIri : asked
    api.requests.push({ cookie, method, request: asked })
    const refused = api.refuse[cookie]
    if (api.down) {
      throw httpError(503, undefined, { request, method })
    }
    if (refused?.all || (refused?.writes && method !== 'GET')) {
      throw httpError(refused.all ?? refused.writes, undefined, { request, method })
    }
    if (request === LIVE && method === 'GET' && api.servesLive) {
      return liveItem()
    }
    if ((request === LIVE || (request === api.draftIri && api.draft)) && method === 'GET') {
      return item()
    }
    if (request.startsWith(DRAFT)) {
      if (!api.draft || request !== api.draftIri) {
        throw httpError(404, undefined, { request, method })
      }
      if (headers['if-match'] !== `"${api.draft.version}"`) {
        throw httpError(412, undefined, { request, method })
      }
      api.draft = { html: body!.html as string, version: api.draft.version + 1 }
      return item()
    }
    if (request === LIVE && drafts && !api.draft) {
      if (headers['if-match'] !== `"${api.live.version}"`) {
        throw httpError(412, undefined, { request, method })
      }
      api.draft = { html: body!.html as string, version: 1 }
      return item()
    }
    if (request === LIVE) {
      if (headers['if-match'] !== `"${api.live.version}"`) {
        throw httpError(412, undefined, { request, method })
      }
      api.live = { html: body!.html as string, version: api.live.version + 1 }
      return item()
    }
    if (method === 'GET') {
      return { member: api.state ? [stateItem()] : [] }
    }
    if (method === 'POST' && api.state) {
      throw httpError(422, { violations: [{ propertyPath: 'component', message: 'exists' }] }, { request, method })
    }
    if (method === 'PATCH' && headers['if-match'] !== `"${api.state?.version}"`) {
      throw httpError(412, undefined, { request, method })
    }
    api.state = { state: body!.state as string, htmlHash: body!.htmlHash as string, version: (api.state?.version ?? 0) + 1 }
    return stateItem()
  }
  return { api, fetchFor, writesBy: () => api.requests.filter(({ method }) => method !== 'GET').map(({ cookie }) => cookie) }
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

  function open(cookie: string) {
    const Signed = class extends WebSocket {
      constructor(address: string) {
        super(address, { headers: { 'cookie': cookie, 'x-forwarded-host': HOST } })
      }
    }
    const socket = new HocuspocusProviderWebsocket({ url, WebSocketPolyfill: Signed, maxAttempts: 1 })
    const provider = new HocuspocusProvider({ websocketProvider: socket, name: TEXT })
    provider.attach()
    const window = Object.assign(provider, { heard: [] as string[], views: [] as RecordsView[], records: undefined as RecordsView | undefined, refused: false })
    provider.on('stateless', ({ payload }: { payload: string }) => {
      const view = readRecords(payload)
      view ? window.views.push(window.records = view) : window.heard.push(payload)
    })
    provider.on('authenticationFailed', () => window.refused = true)
    windows.push(provider)
    return window
  }

  return {
    open,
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
    await new Promise(resolve => setTimeout(resolve, 20))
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
