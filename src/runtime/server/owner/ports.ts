// The outside world the owner and the relays work through: Redis as ioredis gives it, a clock, Hocuspocus's rooms and the API.
import type * as Y from 'yjs'

export interface Redis {
  get: (key: string) => Promise<string | null>
  set: (key: string, value: string, ...options: (string | number)[]) => Promise<'OK' | null>
  incr: (key: string) => Promise<number>
  eval: (script: string, keys: number, ...args: (string | number)[]) => Promise<unknown>
  publish: (channel: string, message: string) => Promise<number>
  scan: (cursor: string, ...args: (string | number)[]) => Promise<[string, string[]]>
  hsetnx: (key: string, field: string, value: string) => Promise<number>
  hset: (key: string, ...fieldsAndValues: string[]) => Promise<number>
  hget: (key: string, field: string) => Promise<string | null>
  hdel: (key: string, ...fields: string[]) => Promise<number>
  hmget: (key: string, ...fields: string[]) => Promise<(string | null)[]>
  pexpire: (key: string, ms: number) => Promise<number>
}

export interface Subscriber {
  subscribe: (...channels: string[]) => Promise<unknown>
  unsubscribe: (...channels: string[]) => Promise<unknown>
  on: (event: 'message', handler: (channel: string, message: string) => void) => unknown
}

export interface Clock {
  now: () => number
  after: (ms: number, run: () => void) => () => void
}

export interface DirectRoom {
  document: Y.Doc | null
  transact: (change: (doc: Y.Doc) => void) => Promise<void>
  disconnect: () => Promise<void>
}

export type OpenRoom = (name: string) => Promise<DirectRoom>

export interface ApiRequest { method: 'GET' | 'PATCH' | 'POST', headers: Record<string, string>, query?: Record<string, string>, body?: unknown }

export interface ApiResponse { status: number, headers: Record<string, string>, body?: unknown }

export type ApiFetch = (url: string, request: ApiRequest) => Promise<ApiResponse>
