// The typed messages between a window, its relay and a text's owner, and their encoding as text with Yjs bytes in base64.
export type Operation
  = | { kind: 'publish', iri: string, targetIri: string, at?: string }
    | { kind: 'delete', iri: string, targetIri: string }
    | { kind: 'restore', iri: string, targetIri: string }
    | { kind: 'keep', room: string, update: Uint8Array }
    | { kind: 'handoff', room: string }
    | { kind: 'moved', room: string }

export type RequestKind = 'read' | 'rows' | 'write' | 'writeRow' | 'createRow' | 'history'

export interface Messages {
  fromWindow:
    | { type: 'locked', opId: string }
    | { type: 'start', opId: string, op: Operation }
    | { type: 'done', opId: string, ok: boolean }
    | { type: 'resync', room: string }
    | { type: 'refresh' }
  toWindow:
    | { type: 'lock', opId: string, until: number }
    | { type: 'unlock', opId: string, epoch: number, base: Uint8Array, prior?: Uint8Array, name?: string, notice?: string }
    | { type: 'moved', epoch: number, name?: string }
    | { type: 'ended', name: string }
    | { type: 'go', opId: string }
    | { type: 'fail', opId: string, reason: string }
  op:
    | { type: 'owner', term: number, server: string }
    | { type: 'typed', term: number, server: string, conn: string, room: string }
    | { type: 'saved', term: number, room: string, version: number, snapshot: Uint8Array }
    | { type: 'moved', term: number, server: string, room: string, epoch: number, name?: string }
    | { type: 'lock', term: number, opId: string, rooms: Record<string, Uint8Array>, until: number, free?: string[] }
    | { type: 'ack', term: number, opId: string, server: string, conns: string[] }
    | { type: 'reply', term: number, opId: string, conn: string, room: string, update: Uint8Array }
    | { type: 'cut', term: number, opId: string, conns: string[] }
    | { type: 'unlock', term: number, opId: string, epochs: Record<string, number>, bases: Record<string, Uint8Array>, priors?: Record<string, Uint8Array>, name?: string, notice?: string, actor?: string, advanced?: Record<string, number> }
    | { type: 'ended', term: number, room: string, name: string }
    | { type: 'start', term: number, server: string, conn: string, person: string, opId: string, op: Operation }
    | { type: 'go', term: number, opId: string }
    | { type: 'fail', term: number, opId: string, reason: string, movedTo?: string, epoch?: number }
    | { type: 'done', term: number, opId: string, ok: boolean, person: string }
    | { type: 'refused', term: number, conn: string, room: string, clientIds: number[], undo: Uint8Array }
    | { type: 'here', term: number, server: string, conns: Record<string, string> }
    | { type: 'left', term: number, server: string, conn: string, room: string, update: Uint8Array }
    | { type: 'refresh', term: number, iri: string }
  relay:
    | { type: 'write', term: number, id: string, server: string, conn: string, kind: RequestKind, iri: string, row?: string, published?: boolean, ifMatch?: string, background: boolean, body?: Record<string, unknown> }
    | { type: 'written', id: string, status: number, etag?: string, body?: unknown }
}

export type Hop = keyof Messages

type Kind = 'text' | 'count' | 'flag' | 'bytes' | 'texts' | 'counts' | 'textsBy' | 'countsBy' | 'bytesBy' | 'object' | 'json' | 'request' | 'op'
type Shape = Record<string, Kind | `${Kind}?`>

const shapes: { [H in Hop]: Record<string, Shape> } = {
  fromWindow: {
    locked: { opId: 'text' },
    start: { opId: 'text', op: 'op' },
    done: { opId: 'text', ok: 'flag' },
    resync: { room: 'text' },
    refresh: {},
  },
  toWindow: {
    lock: { opId: 'text', until: 'count' },
    unlock: { opId: 'text', epoch: 'count', base: 'bytes', prior: 'bytes?', name: 'text?', notice: 'text?' },
    moved: { epoch: 'count', name: 'text?' },
    ended: { name: 'text' },
    go: { opId: 'text' },
    fail: { opId: 'text', reason: 'text' },
  },
  op: {
    owner: { term: 'count', server: 'text' },
    typed: { term: 'count', server: 'text', conn: 'text', room: 'text' },
    saved: { term: 'count', room: 'text', version: 'count', snapshot: 'bytes' },
    moved: { term: 'count', server: 'text', room: 'text', epoch: 'count', name: 'text?' },
    lock: { term: 'count', opId: 'text', rooms: 'bytesBy', until: 'count', free: 'texts?' },
    ack: { term: 'count', opId: 'text', server: 'text', conns: 'texts' },
    reply: { term: 'count', opId: 'text', conn: 'text', room: 'text', update: 'bytes' },
    cut: { term: 'count', opId: 'text', conns: 'texts' },
    unlock: { term: 'count', opId: 'text', epochs: 'countsBy', bases: 'bytesBy', priors: 'bytesBy?', name: 'text?', notice: 'text?', actor: 'text?', advanced: 'countsBy?' },
    ended: { term: 'count', room: 'text', name: 'text' },
    start: { term: 'count', server: 'text', conn: 'text', person: 'text', opId: 'text', op: 'op' },
    go: { term: 'count', opId: 'text' },
    fail: { term: 'count', opId: 'text', reason: 'text', movedTo: 'text?', epoch: 'count?' },
    done: { term: 'count', opId: 'text', ok: 'flag', person: 'text' },
    refused: { term: 'count', conn: 'text', room: 'text', clientIds: 'counts', undo: 'bytes' },
    here: { term: 'count', server: 'text', conns: 'textsBy' },
    left: { term: 'count', server: 'text', conn: 'text', room: 'text', update: 'bytes' },
    refresh: { term: 'count', iri: 'text' },
  },
  relay: {
    write: { term: 'count', id: 'text', server: 'text', conn: 'text', kind: 'request', iri: 'text', row: 'text?', published: 'flag?', ifMatch: 'text?', background: 'flag', body: 'object?' },
    written: { id: 'text', status: 'count', etag: 'text?', body: 'json?' },
  },
}

const operations: Record<Operation['kind'], Shape> = {
  publish: { iri: 'text', targetIri: 'text', at: 'text?' },
  delete: { iri: 'text', targetIri: 'text' },
  restore: { iri: 'text', targetIri: 'text' },
  keep: { room: 'text', update: 'bytes' },
  handoff: { room: 'text' },
  moved: { room: 'text' },
}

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
const isCount = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0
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
    case 'countsBy':
      return isRecord(value) ? Object.fromEntries(Object.entries(value).map(([key, count]) => [key, countOf(count)])) : refuse()
    case 'bytesBy':
      return isRecord(value) ? Object.fromEntries(Object.entries(value).map(([key, bytes]) => [key, convert('bytes', bytes, sending)])) : refuse()
    case 'object':
      return isRecord(value) ? value : refuse()
    case 'json':
      return value
    case 'request':
      return REQUESTS.includes(value as RequestKind) ? value : refuse()
    case 'op': {
      const shape = isRecord(value) && typeof value.kind === 'string' && Object.hasOwn(operations, value.kind) ? operations[value.kind as Operation['kind']] : refuse()
      return { kind: (value as Record<string, unknown>).kind, ...fields(shape, value as Record<string, unknown>, sending) }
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
