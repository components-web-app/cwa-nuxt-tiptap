// Sends an operation's unlock from what its edit took: the op count, whether the edit changed the room, the room's state vector and the update since the lock, the last save's snapshot as base, what refusals taken into the op took out, the snapshot from just before the edit, the notice, whether it deleted the draft and the window that started it. It never reads the room's document.
import type { OwnerCore } from '../owner/core'
import type { Edited } from './edit'

export interface Unlocking {
  opId: string
  ops: number
  edited: Edited
  base: Uint8Array
  takeOut: Uint8Array
  notice?: string
  deleted?: boolean
  actor?: string
}

export function unlock(core: OwnerCore, { opId, ops, edited, base, takeOut, notice, deleted, actor }: Unlocking) {
  core.send({ type: 'unlock', opId, room: core.room().name, ops, changed: edited.changed, sv: edited.sv, edit: edited.edit, base, takeOut, prior: edited.prior, ...(notice && { notice }), ...(deleted && { deleted }), ...(actor && { actor }) })
}
