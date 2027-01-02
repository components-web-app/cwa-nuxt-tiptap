// The routes, text names and messages the browser and the server share.
import type { RemoteUser } from '#cwa/composables/cwa-events'

export const COLLABORATION_ROUTE = '/_cwa/collaboration'
export const OP_ROUTE = `${COLLABORATION_ROUTE}/op`
export const ROOM_MAP = 'cwa'
export const LOCK_MS = 15_000

export type LockReason = 'publish' | 'delete' | 'restore' | 'keep' | 'outside'

export interface Notice { reason: LockReason, user?: Pick<RemoteUser, 'id' | 'name'> }

export interface Lock { reason: LockReason, until: number }

export interface RoomState { lineage?: string, lock?: Lock, notice?: Notice & { at: number }, gone?: boolean }

export type ServerMessage
  = | { type: 'saved', vector: string, resource?: unknown }
    | { type: 'failed', message: string }

export type OpRequest
  = | { action: 'publish' | 'delete' | 'restore', iri: string, step: 'begin' | 'end' }
    | { action: 'keep', iri: string, field: string, html: string }
    | { action: 'save', iri: string, field: string }

export interface TextName { host: string, iri: string, field: string }

const NAME = /^((?:[\w-]+\.)*[\w-]+(?::\d{1,5})?|\[[\da-f:.]+\](?::\d{1,5})?)(\/[\w/-]+)#(\w+)$/i

export function textName({ host, iri, field }: TextName) {
  return `${host}${iri}#${field}`
}

export function readTextName(name: string): TextName | undefined {
  const [, host, iri, field] = NAME.exec(name) ?? []
  return host && iri && field ? { host: host.toLowerCase(), iri, field } : undefined
}

export const routeUnder = (baseURL: string, route: string) => `/${baseURL}/${route}`.replace(/\/{2,}/g, '/')

export const encodeMessage = (message: ServerMessage) => JSON.stringify(message)

export function readMessage(payload: string): ServerMessage | undefined {
  try {
    const message = JSON.parse(payload) as ServerMessage
    return typeof message?.type === 'string' ? message : undefined
  }
  catch {
    return undefined
  }
}
