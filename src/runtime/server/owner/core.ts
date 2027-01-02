// The contracts between a text's owner and the parts it runs: the room it holds, the version its saves go to, one save, and what an operation may ask of it.
import type * as Y from 'yjs'
import type { DeletedAt, Messages, Operation, OpRan, RefuseWhy } from '../../co-editing/protocol'
import type { Answer, ReadRequest } from '../linking/relay-write'
import type { ApiWrites } from '../saving/api-writes'
import type { RoomEntry } from '../text/room-entry'
import type { Holder } from '../saving/proxy'
import type { StateBlob, TextBlobs } from '../text/state-blob'
import type { Row, Unread } from '../text/state-row'
import type { Change } from '../saving/contributors'
import type { DeleteSet } from '../../co-editing/delete-sets'
import type { Text } from './names'
import type { Clock } from './ports'
import type { Term } from './term'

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

export type Written = Row | 'refused' | 'unknown'

export type Label = Pick<StateBlob, 'gen' | 'lineage'>

export type SaveOutcome = 'saved' | 'nothing' | 'unsaved' | 'outside' | 'gone' | 'refused' | 'failed' | 'stopped'

export interface OwnerTexts {
  toHtml: (doc: Y.Doc) => Html
  hash: (html: Html) => string
  same: (one: Html, other: Html) => boolean
  replace: (doc: Y.Doc, html: Html) => void
  seed: (html: Html) => Uint8Array
}

export interface SaverDeps {
  text: Text
  server: string
  texts: OwnerTexts
  blobs: TextBlobs
  room: () => TextRoom
  entry: Pick<RoomEntry, 'landed'>
  term: Pick<Term, 'term' | 'check' | 'answer'>
  ops: () => number
  deletes: () => DeletedAt[]
  ran: () => OpRan[]
  request: (build: ReadRequest, iri: string, holder: Holder) => Promise<Answer>
  write: ApiWrites['write']
  fresh: (iri: string, holder: Holder) => Promise<Fresh>
  writeRow: (target: Target, y: Uint8Array, html: Html) => Promise<Written>
  retarget: (target: Target, saved?: Saved) => void
  outside: (fresh: Extract<Fresh, { gone: false }>) => void
  gone: () => void
  refuse: (holder: Holder) => void
  higher: (row: Row) => void
  later: (holder: Holder) => void
  credit: (change: Change) => void
  contributors: (base: Y.Snapshot, now: Y.Snapshot, wait: boolean) => Promise<string[]>
  reportSaving: () => void
  reportSaved: (item: unknown) => void
  reportFailed: (status: number, holder: Holder) => void
  log?: (event: string, fields: Record<string, unknown>) => void
}

export interface SaveOptions {
  alone?: boolean
  background?: boolean
  wait?: boolean
  stale?: () => boolean
}

export interface Saver {
  save: (input: SaveInput, holder: Holder, options?: SaveOptions) => Promise<SaveOutcome>
}

export interface OwnerCore {
  text: Text
  server: string
  clock: Clock
  texts: OwnerTexts
  term: Pick<Term, 'check' | 'act'>
  ops: () => number
  nextOps: () => Promise<number>
  deletes: () => DeletedAt[]
  deleted: (at: DeletedAt) => void
  ran: (at: OpRan) => void
  ended: (at: OpRan) => void
  send: (message: OpBody) => void
  room: () => TextRoom
  entry: Pick<RoomEntry, 'edit' | 'editIn'>
  present: () => string[]
  keyed: () => Promise<string[]>
  hold: (on: boolean) => void
  save: (input: SaveInput, holder?: Holder, alone?: boolean) => Promise<SaveOutcome>
  typist: () => Holder | undefined
  erasedBesides: (conn: string) => DeleteSet
  credit: (change: Change) => void
  fresh: (iri: string) => Promise<Fresh>
  request: (build: ReadRequest, iri: string) => Promise<Answer>
  writeRow: (target: Target, y: Uint8Array, html: Html, label?: Label) => Promise<Written>
  restoreRow: (target: Target, before: Row) => Promise<Written>
  apart: () => Promise<Label>
  retarget: (target: Target, saved?: Saved) => void
  reportSaved: (item: unknown) => void
  standDown: () => void
  log: (event: string, fields?: Record<string, string | number | boolean | undefined>) => void
}

export interface Pipeline {
  start: (message: Extract<Op, { type: 'start' }> & { op: Operation }) => void
  heard: (message: Extract<Op, { type: 'ack' | 'done' }>) => void
  outside: (fresh: Extract<Fresh, { gone: false }>) => void
  gone: () => void
  refuse: (conn: string, clientIds: number[], undo: Uint8Array, seen: Uint8Array, copies?: number[], why?: RefuseWhy) => void
  open: (outside?: Extract<Fresh, { gone: false }>) => void
  stop: (reason: string) => void
  readonly running: boolean
  readonly notice: { text: string, opId: string } | undefined
}
