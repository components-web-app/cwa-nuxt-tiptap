// Runs one API request for a text's owner with the cookie of a connection this server holds, only for that connection's own text and the draft and rows the API names for it read with that cookie, answering gone when that read finds the text gone or no longer names the address asked for, building the URL from the site's own config, giving each call only the time the owner left it and making none too late, and answers with only the status, ETag and body.
import { gunzipSync, gzipSync } from 'node:zlib'
import { decodeMessage, encodeMessage } from '../../co-editing/protocol'
import type { Messages, RequestKind } from '../../co-editing/protocol'
import { REQUEST_MS, SERVER_CLIENT_ID } from '../saving/api'
import type { ApiFetch, ApiRequest } from '../owner/ports'
import type { Bus } from '../owner/bus'
import { relayChannel } from '../owner/names'
import { STATES, stateOf } from '../saving/states'

export const MISDIRECTED = 421
const MIN_CALL_MS = 500
const HISTORY = '/_/change_history_entries'
const WRITES: RequestKind[] = ['write', 'writeRow', 'createRow']

export interface OwnerRequest { kind: RequestKind, iri: string, row?: string, published?: boolean, ifMatch?: string, background: boolean, body?: Record<string, unknown>, within?: number }

export interface Answer { status: number, etag?: string, body?: unknown }

export interface HeldConnection {
  id: string
  text: string
  published: string
  iri: string
  field: string
  cookie: string
  canWrite: boolean
  open: boolean
  leaving: boolean
}

type Write = Extract<Messages['relay'], { type: 'write' }>

const misdirected: Answer = { status: MISDIRECTED, body: { reason: 'refused' } }
const closed: Answer = { status: MISDIRECTED, body: { reason: 'closed' } }
const late: Answer = { status: MISDIRECTED, body: { reason: 'late' } }
const isPath = (path: string) => path.startsWith('/') && !path.startsWith('//') && !path.includes('\\')

export function compressRelay(message: Messages['relay']) {
  return gzipSync(encodeMessage('relay', message)).toString('base64')
}

export function decompressRelay(text: string) {
  try {
    return decodeMessage('relay', gunzipSync(Buffer.from(text, 'base64')).toString())
  }
  catch {
    return undefined
  }
}

export function createRelayWrites({ apiUrl, fetch, connection, highestTerm, now = Date.now }: { apiUrl: string, fetch: ApiFetch, connection: (id: string) => HeldConnection | undefined, highestTerm: (text: string, term: number) => boolean, now?: () => number }) {
  const api = new URL(apiUrl)
  const learned = new Map<string, Set<string>>()

  const named = (text: string) => learned.get(text) ?? learned.set(text, new Set()).get(text)!
  const allowed = (held: HeldConnection, iri: string) => iri === held.iri || iri === held.published || named(held.text).has(iri)

  function learn(held: HeldConnection, kind: RequestKind, body: unknown) {
    const item = (body ?? {}) as Record<string, unknown>
    const known = named(held.text)
    const add = (value: unknown) => typeof value === 'string' && isPath(value) && known.add(value)
    if (kind === 'rows') {
      ((item.member ?? []) as Record<string, unknown>[]).forEach(row => add(row['@id']))
      return
    }
    add(item['@id'])
    if (kind !== 'createRow') {
      add(item.draftResource)
      add(item.publishedResource)
    }
  }

  const rowKnown = (held: HeldConnection, request: OwnerRequest) => request.kind !== 'writeRow' || (!!request.row && named(held.text).has(request.row))

  async function call(held: HeldConnection, request: OwnerRequest, left: () => number): Promise<Answer> {
    const built = toApi(held, request)
    const url = built && new URL(built[0], api)
    if (!built || url!.origin !== api.origin) {
      return misdirected
    }
    const time = left()
    if (time < MIN_CALL_MS) {
      return late
    }
    try {
      const { status, headers, body } = await fetch(url!.href, { ...built[1], timeout: Math.min(REQUEST_MS, time) })
      status < 300 && learn(held, request.kind, body)
      return { status, ...(headers.etag && { etag: headers.etag }), ...(body !== undefined && { body }) }
    }
    catch {
      return { status: 0 }
    }
  }

  async function vouched(held: HeldConnection, request: OwnerRequest, usable: () => boolean, left: () => number): Promise<boolean | Answer> {
    const published = allowed(held, request.iri) ? undefined : await call(held, { kind: 'read', iri: held.published, background: true }, left)
    if (published?.status === 404 || (published && published.status >= 200 && published.status < 300 && !allowed(held, request.iri))) {
      return { status: 404 }
    }
    usable() && allowed(held, request.iri) && !rowKnown(held, request) && await call(held, { kind: 'rows', iri: request.iri, background: true }, left)
    return allowed(held, request.iri) && rowKnown(held, request)
  }

  function toApi(held: HeldConnection, request: OwnerRequest): [string, ApiRequest] | undefined {
    const headers: Record<string, string> = { 'cookie': held.cookie, 'x-cwa-client-id': SERVER_CLIENT_ID, ...(request.background && { 'x-cwa-background': '1' }), ...(request.ifMatch && { 'if-match': request.ifMatch }) }
    const query: Record<string, string> = request.published ? { published: 'true' } : {}
    switch (request.kind) {
      case 'read':
        return [request.iri, { method: 'GET', headers, query }]
      case 'write':
        return [request.iri, { method: 'PATCH', headers: { ...headers, 'content-type': 'application/merge-patch+json' }, query, body: request.body }]
      case 'history':
        return [HISTORY, { method: 'GET', headers, query: { resource: request.iri, values: 'false' } }]
      case 'rows':
        return [STATES, { method: 'GET', headers, query: stateOf(request.iri, held.field) }]
      case 'createRow':
        return [STATES, { method: 'POST', headers: { ...headers, 'content-type': 'application/ld+json' }, body: { ...request.body, ...stateOf(request.iri, held.field) } }]
      case 'writeRow':
        return request.row && named(held.text).has(request.row) ? [request.row, { method: 'PATCH', headers: { ...headers, 'content-type': 'application/merge-patch+json' }, body: request.body }] : undefined
    }
  }

  return {
    async run(id: string, request: OwnerRequest, term: number): Promise<Answer> {
      const usable = (conn = connection(id)) => !!conn && (conn.open || (conn.leaving && WRITES.includes(request.kind)))
      const until = request.within === undefined ? Infinity : now() + request.within
      const left = () => until - now()
      const held = connection(id)
      if (!held || !usable(held)) {
        return closed
      }
      if (!held.canWrite || !highestTerm(held.text, term) || !isPath(request.iri)) {
        return misdirected
      }
      const vouchedFor = await vouched(held, request, usable, left)
      if (!usable()) {
        return closed
      }
      if (left() < MIN_CALL_MS) {
        return late
      }
      if (typeof vouchedFor === 'object') {
        return vouchedFor
      }
      if (!vouchedFor) {
        return misdirected
      }
      if (!held.open) {
        held.leaving = false
      }
      return call(held, request, left)
    },
  }
}

export type RelayWrites = ReturnType<typeof createRelayWrites>

export async function serveRelayWrites({ bus, site, server, run }: { bus: Bus, site: string, server: string, run: (id: string, request: OwnerRequest, term: number) => Promise<Answer> }) {
  return bus.listen(relayChannel(site, server), async (text) => {
    const message = decompressRelay(text)
    if (message?.type !== 'write') {
      return
    }
    const { type: _type, term, id, server: from, conn, ...request } = message as Write
    const answer = await run(conn, request, term)
    bus.publish(relayChannel(site, from), compressRelay({ type: 'written', id, ...answer }))
  })
}
