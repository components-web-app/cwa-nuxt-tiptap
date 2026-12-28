// Sends an operation's unlock from what its edit took: the op count, whether the edit changed the room, the room's state vector and the update since the lock, the last save's snapshot as base, the snapshot from just before the edit, the notice and who acted. It never reads the room's document.
import type { OwnerCore } from '../owner/core'
import type { Edited } from './edit'

export interface Unlocking {
  opId: string
  ops: number
  edited: Edited
  base: Uint8Array
  notice?: string
  actor?: string
}

export function unlock(core: OwnerCore, { opId, ops, edited, base, notice, actor }: Unlocking) {
  core.send({ type: 'unlock', opId, room: core.room().name, ops, changed: edited.changed, sv: edited.sv, edit: edited.edit, base, prior: edited.prior, ...(notice && { notice }), ...(actor && { actor }) })
}
