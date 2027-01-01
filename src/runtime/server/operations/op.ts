// The contract every operation is written to, run at its op count and told whether its starter gave up on it: whether it saves first, the module request it runs, the text it puts into the room, whether that only takes typing out and so goes in before it is saved, the rows it writes, the notice it leaves, and whether it deleted the draft.
import type { Operation, RefuseWhy } from '../../co-editing/protocol'
import type { Fresh, Html, OwnerCore } from '../owner/core'
import type { Change } from './edit'

export type Kind = Operation['kind'] | 'outside' | 'refuse' | 'gone'

export interface Started {
  opId: string
  kind: Kind
  op?: Operation
  server?: string
  conn?: string
  person?: string
  user?: string
  outside?: Extract<Fresh, { gone: false }>
  refused?: { conn: string, clientIds: number[], undo: Uint8Array, seen: Uint8Array[], copies: number[], why: RefuseWhy }
  tries?: number
  heard?: number
}

export interface OpContext {
  core: OwnerCore
  started: Started
  ops: number
  cut: { landed: boolean, stored: Html }
  go: () => Promise<boolean>
  gaveUp: () => boolean
}

export interface OpDescription {
  kind: Kind
  saveFirst: boolean
  action: 'go' | 'none'
  before?: (ctx: OpContext) => Promise<void>
  edit: (ctx: OpContext) => Promise<Change>
  after?: (ctx: OpContext) => Promise<void>
  failed?: (ctx: OpContext, answered: boolean) => Promise<void>
  notice: (ctx: OpContext) => string | undefined
  deletedDraft?: () => boolean
  readOnly?: true
  takesOutTyping?: true
}
