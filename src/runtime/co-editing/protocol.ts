// The typed messages between a window, its relay and a text's owner, why a typist's typing is taken out, an op of a kind this version no longer runs, read as retired, the record a hello keeps of each recent Delete and of each recent op's save and removals, their encoding as text with Yjs bytes in base64, and what a count in one is.
export type Operation
  = | { kind: 'publish', iri: string, targetIri: string, at?: string }
    | { kind: 'delete', iri: string, targetIri: string }
    | { kind: 'restore', iri: string, targetIri: string }

export interface RetiredOp { kind: 'retired' }

export type RefuseWhy = 'refused' | 'unconfirmed'

export type RequestKind = 'read' | 'rows' | 'write' | 'writeRow' | 'createRow' | 'history'

export interface OpRan { ops: number, saved: Uint8Array, removed: Uint8Array }

export interface DeletedAt { ops: number, opId: string, notice?: string, saved?: Uint8Array, removed?: Uint8Array, undone?: true }

export interface Messages {
  fromWindow:
    | { type: 'locked', opId: string, sv: Uint8Array, seen: Uint8Array }
    | { type: 'start', opId: string, op: Operation | RetiredOp }
    | { type: 'done', opId: string, ok: boolean }
    | { type: 'hello', after?: number }
    | { type: 'refresh' }
  toWindow:
    | { type: 'lock', opId: string, until: number }
    | { type: 'unlock', opId: string, ops: number, changed: boolean, sv: Uint8Array, edit: Uint8Array, base: Uint8Array, takeOut: Uint8Array, prior: Uint8Array, notice?: string, deleted?: boolean }
    | { type: 'hello', gen: number, ops: number, base: Uint8Array, notice?: string, noticeOp?: string, deletes?: DeletedAt[], ran?: OpRan[] }
    | { type: 'lineage', gen: number }
    | { type: 'go', opId: string }
    | { type: 'fail', opId: string, reason: string }
    | { type: 'saved', base: Uint8Array }
  op:
    | { type: 'owner', term: number, server: string }
    | { type: 'typed', term: number, server: string, conn: string, room: string, user: string, seq: number, credit: Uint8Array, erased: Uint8Array }
    | { type: 'saved', term: number, room: string, version: number, snapshot: Uint8Array }
    | { type: 'lock', term: number, opId: string, room: string, until: number }
    | { type: 'ack', term: number, opId: string, server: string, conns: string[], sv: Uint8Array, seen: Uint8Array }
    | { type: 'cut', term: number, opId: string, conns: string[] }
    | { type: 'gone', term: number }
    | { type: 'unlock', term: number, opId: string, room: string, ops: number, changed: boolean, sv: Uint8Array, edit: Uint8Array, base: Uint8Array, takeOut: Uint8Array, prior: Uint8Array, notice?: string, deleted?: boolean }
    | { type: 'start', term: number, server: string, conn: string, person: string, user: string, opId: string, op: Operation | RetiredOp }
    | { type: 'go', term: number, opId: string }
    | { type: 'fail', term: number, opId: string, reason: string }
    | { type: 'done', term: number, server: string, opId: string, ok: boolean, person: string, left?: true }
    | { type: 'refused', term: number, server: string, conn: string, room: string, clientIds: number[], undo: Uint8Array, seen: Uint8Array, change: Uint8Array, copies: number[], why?: RefuseWhy }
    | { type: 'barred', term: number, person: string }
    | { type: 'here', term: number, server: string, conns: Record<string, string> }
    | { type: 'left', term: number, server: string, conn: string, room: string, update: Uint8Array }
    | { type: 'refresh', term: number, server: string, iri: string }
    | { type: 'ask', term: number, id: string, server: string, conn: string, room: string, after?: number }
    | { type: 'hello', term: number, id: string, gen: number, ops: number, base: Uint8Array, holds: Uint8Array, notice?: string, noticeOp?: string, deletes?: DeletedAt[], ran?: OpRan[] }
    | { type: 'lineage', term: number, room: string, gen: number }
  relay:
    | { type: 'write', term: number, id: string, server: string, conn: string, kind: RequestKind, iri: string, row?: string, published?: boolean, ifMatch?: string, background: boolean, body?: Record<string, unknown>, within?: number, contributors?: string[] }
    | { type: 'written', id: string, status: number, etag?: string, body?: unknown }
}

export type Hop = keyof Messages

type Kind = 'text' | 'count' | 'flag' | 'bytes' | 'texts' | 'counts' | 'textsBy' | 'object' | 'json' | 'request' | 'op' | 'deletes' | 'ran'
type Shape = Record<string, Kind | `${Kind}?`>

const shapes: { [H in Hop]: Record<string, Shape> } = {
  fromWindow: {
    locked: { opId: 'text', sv: 'bytes', seen: 'bytes' },
    start: { opId: 'text', op: 'op' },
    done: { opId: 'text', ok: 'flag' },
    hello: { after: 'count?' },
    refresh: {},
  },
  toWindow: {
    lock: { opId: 'text', until: 'count' },
    unlock: { opId: 'text', ops: 'count', changed: 'flag', sv: 'bytes', edit: 'bytes', base: 'bytes', takeOut: 'bytes', prior: 'bytes', notice: 'text?', deleted: 'flag?' },
    hello: { gen: 'count', ops: 'count', base: 'bytes', notice: 'text?', noticeOp: 'text?', deletes: 'deletes?', ran: 'ran?' },
    lineage: { gen: 'count' },
    go: { opId: 'text' },
    fail: { opId: 'text', reason: 'text' },
    saved: { base: 'bytes' },
  },
  op: {
    owner: { term: 'count', server: 'text' },
    typed: { term: 'count', server: 'text', conn: 'text', room: 'text', user: 'text', seq: 'count', credit: 'bytes', erased: 'bytes' },
    saved: { term: 'count', room: 'text', version: 'count', snapshot: 'bytes' },
    lock: { term: 'count', opId: 'text', room: 'text', until: 'count' },
    ack: { term: 'count', opId: 'text', server: 'text', conns: 'texts', sv: 'bytes', seen: 'bytes' },
    cut: { term: 'count', opId: 'text', conns: 'texts' },
    gone: { term: 'count' },
    unlock: { term: 'count', opId: 'text', room: 'text', ops: 'count', changed: 'flag', sv: 'bytes', edit: 'bytes', base: 'bytes', takeOut: 'bytes', prior: 'bytes', notice: 'text?', deleted: 'flag?' },
    start: { term: 'count', server: 'text', conn: 'text', person: 'text', user: 'text', opId: 'text', op: 'op' },
    go: { term: 'count', opId: 'text' },
    fail: { term: 'count', opId: 'text', reason: 'text' },
    done: { term: 'count', server: 'text', opId: 'text', ok: 'flag', person: 'text', left: 'flag?' },
    refused: { term: 'count', server: 'text', conn: 'text', room: 'text', clientIds: 'counts', undo: 'bytes', seen: 'bytes', change: 'bytes', copies: 'counts', why: 'text?' },
    barred: { term: 'count', person: 'text' },
    here: { term: 'count', server: 'text', conns: 'textsBy' },
    left: { term: 'count', server: 'text', conn: 'text', room: 'text', update: 'bytes' },
    refresh: { term: 'count', server: 'text', iri: 'text' },
    ask: { term: 'count', id: 'text', server: 'text', conn: 'text', room: 'text', after: 'count?' },
    hello: { term: 'count', id: 'text', gen: 'count', ops: 'count', base: 'bytes', holds: 'bytes', notice: 'text?', noticeOp: 'text?', deletes: 'deletes?', ran: 'ran?' },
    lineage: { term: 'count', room: 'text', gen: 'count' },
  },
  relay: {
    write: { term: 'count', id: 'text', server: 'text', conn: 'text', kind: 'request', iri: 'text', row: 'text?', published: 'flag?', ifMatch: 'text?', background: 'flag', body: 'object?', within: 'count?', contributors: 'texts?' },
    written: { id: 'text', status: 'count', etag: 'text?', body: 'json?' },
  },
}

const operations: Record<Operation['kind'], Shape> = {
  publish: { iri: 'text', targetIri: 'text', at: 'text?' },
  delete: { iri: 'text', targetIri: 'text' },
  restore: { iri: 'text', targetIri: 'text' },
}

const deletedAt: Shape = { ops: 'count', opId: 'text', notice: 'text?', saved: 'bytes?', removed: 'bytes?' }

const opRan: Shape = { ops: 'count', saved: 'bytes', removed: 'bytes' }

const REQUESTS: RequestKind[] = ['read', 'rows', 'write', 'writeRow', 'createRow', 'history']
const BASE64 = /^(?:[A-Z0-9+/]{4})*(?:[A-Z0-9+/]{2}==|[A-Z0-9+/]{3}=)?$/i
const CHUNK = 0x8000

function toBase64(bytes: Uint8Array) {
  let text = ''
  for (let at = 0; at < bytes.length; at += CHUNK) {
    text += String.fromCharCode(...bytes.subarray(at, at + CHUNK))
  }
  return btoa(text)
}

function fromBase64(text: string) {
  return Uint8Array.from(atob(text), char => char.charCodeAt(0))
}

class Malformed extends Error {}

const refuse = (): never => {
  throw new Malformed('A co-editing message is malformed')
}
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)
export const isCount = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0
const textOf = (value: unknown) => typeof value === 'string' && value !== '' ? value : refuse()
const countOf = (value: unknown) => isCount(value) ? value : refuse()

function convert(kind: Kind, value: unknown, sending: boolean): unknown {
  switch (kind) {
    case 'text':
      return textOf(value)
    case 'count':
      return countOf(value)
    case 'flag':
      return typeof value === 'boolean' ? value : refuse()
    case 'bytes':
      return sending
        ? value instanceof Uint8Array ? toBase64(value) : refuse()
        : typeof value === 'string' && BASE64.test(value) ? fromBase64(value) : refuse()
    case 'texts':
      return Array.isArray(value) ? value.map(textOf) : refuse()
    case 'counts':
      return Array.isArray(value) ? value.map(countOf) : refuse()
    case 'textsBy':
      return isRecord(value) ? Object.fromEntries(Object.entries(value).map(([key, text]) => [key, textOf(text)])) : refuse()
    case 'object':
      return isRecord(value) ? value : refuse()
    case 'json':
      return value
    case 'request':
      return REQUESTS.includes(value as RequestKind) ? value : refuse()
    case 'deletes':
      return Array.isArray(value) ? value.map(one => isRecord(one) ? fields(deletedAt, one, sending) : refuse()) : refuse()
    case 'ran':
      return Array.isArray(value) ? value.map(one => isRecord(one) ? fields(opRan, one, sending) : refuse()) : refuse()
    case 'op': {
      const kind = isRecord(value) ? textOf(value.kind) : refuse()
      if (!Object.hasOwn(operations, kind)) {
        return sending ? refuse() : { kind: 'retired' }
      }
      return { kind, ...fields(operations[kind as Operation['kind']], value as Record<string, unknown>, sending) }
    }
  }
}

function fields(shape: Shape, from: Record<string, unknown>, sending: boolean) {
  return Object.fromEntries(Object.entries(shape).flatMap(([name, wanted]) => {
    const optional = wanted.endsWith('?')
    if (optional && from[name] === undefined) {
      return []
    }
    return [[name, convert(wanted.replace('?', '') as Kind, from[name], sending)]]
  }))
}

function shaped(hop: Hop, message: unknown, sending: boolean) {
  const shape = isRecord(message) && typeof message.type === 'string' && Object.hasOwn(shapes[hop], message.type) ? shapes[hop][message.type]! : refuse()
  return { type: (message as Record<string, unknown>).type, ...fields(shape, message as Record<string, unknown>, sending) }
}

export function encodeMessage<H extends Hop>(hop: H, message: Messages[H]) {
  return JSON.stringify(shaped(hop, message, true))
}

export function decodeMessage<H extends Hop>(hop: H, text: string): Messages[H] | undefined {
  try {
    return shaped(hop, JSON.parse(text), false) as Messages[H]
  }
  catch {
    return undefined
  }
}
