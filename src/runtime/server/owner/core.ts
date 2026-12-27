// The contracts between a text's owner and the parts it runs: the room it holds, the version its saves go to, one save, and what an operation may ask of it.
import type * as Y from 'yjs'
import type { Messages } from '../../co-editing/protocol'
import type { Answer, OwnerRequest } from '../linking/relay-write'
import type { Holder } from '../saving/proxy'
import type { Authors, TextBlobs } from '../text/state-blob'
import type { Row, Unread } from '../text/state-row'
import type { Text } from './names'
import type { Clock } from './ports'

export type Html = string | null

export type Op = Messages['op']

export type OpBody = Op extends infer M ? M extends Op ? Omit<M, 'term'> : never : never

export interface Target {
  iri: string
  draft: boolean
  publishable: boolean
  version: number
  html: Html
  row: Row | undefined
  unread?: Unread
}

export interface Saved {
  y: Uint8Array
  snapshot: Y.Snapshot
  html: Html
}

export interface TextRoom {
  text: Text
  name: string
  gen: number
  lineage: string
  doc: Y.Doc
  target: Target
  saved: Saved
}

export type Fresh
  = | { gone: true }
    | { gone: false, iri: string, draft: boolean, version: number, html: Html, row: Row | undefined, unread?: Unread, item: unknown }

export interface SaveInput {
  y: Uint8Array
  snapshot: Uint8Array
  html: Html
  edit?: Uint8Array
}

export type SaveOutcome = 'saved' | 'nothing' | 'unsaved' | 'outside' | 'gone' | 'refused' | 'failed' | 'stopped'

export interface OwnerTexts {
  toHtml: (doc: Y.Doc) => Html
  hash: (html: Html) => string
  replace: (doc: Y.Doc, html: Html) => void
  seed: (html: Html) => Uint8Array
}

export interface SaverDeps {
  text: Text
  server: string
  texts: OwnerTexts
  blobs: TextBlobs
  origin: unknown
  room: () => TextRoom
  term: () => number
  ops: () => number
  authors: (y: Uint8Array) => Promise<Authors>
  reserve: (update: Uint8Array) => Promise<void>
  acting: () => boolean
  request: (build: OwnerRequest, iri: string, holder: Holder) => Promise<Answer>
  fresh: (iri: string, holder: Holder) => Promise<Fresh>
  retarget: (target: Target, saved?: Saved) => void
  outside: (fresh: Extract<Fresh, { gone: false }>) => void
  gone: () => void
  refuse: (holder: Holder) => void
  higher: (row: Row) => void
  later: (holder: Holder) => void
  reportSaving: () => void
  reportSaved: (item: unknown) => void
  reportFailed: (status: number, holder: Holder) => void
  log?: (event: string, fields: Record<string, unknown>) => void
}

export interface SaveOptions {
  alone?: boolean
  background?: boolean
}

export interface Saver {
  save: (input: SaveInput, holder: Holder, options?: SaveOptions) => Promise<SaveOutcome>
}

export interface OwnerCore {
  text: Text
  server: string
  clock: Clock
  origin: unknown
  texts: OwnerTexts
  acting: () => boolean
  term: () => number
  ops: () => number
  nextOps: () => Promise<number>
  send: (message: OpBody) => void
  room: () => TextRoom
  present: () => string[]
  keyed: () => Promise<string[]>
  hold: (on: boolean) => void
  save: (input: SaveInput, holder?: Holder, alone?: boolean) => Promise<SaveOutcome>
  typist: () => Holder | undefined
  fresh: (iri: string) => Promise<Fresh>
  request: (build: OwnerRequest, iri: string) => Promise<Answer>
  writeRow: (target: Target, y: Uint8Array, html: Html) => Promise<Row | undefined>
  reserve: (update: Uint8Array) => Promise<void>
  retarget: (target: Target, saved?: Saved) => void
  reportSaved: (item: unknown) => void
  log: (event: string, fields?: Record<string, string | number | boolean | undefined>) => void
}

export interface Pipeline {
  start: (message: Extract<Op, { type: 'start' }>) => void
  heard: (message: Extract<Op, { type: 'ack' | 'done' }>) => void
  outside: (fresh: Extract<Fresh, { gone: false }>) => void
  gone: () => void
  refuse: (conn: string, clientIds: number[], undo: Uint8Array) => void
  open: (outside?: Extract<Fresh, { gone: false }>) => void
  stop: (reason: string) => void
  readonly running: boolean
  readonly notice: string | undefined
}
