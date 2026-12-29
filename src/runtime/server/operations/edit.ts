// Makes an operation's change as one transaction, taking out again any copies it puts back that it is told to, in the text's room through its room entry or in a copy of it to go into the room once saved, takes in that same step what the unlock carries and the save needs, and credits it to nobody, or to whoever chose it, and saves it: a row write when it holds its target's stored text, a copy's taken as saved unless that write was refused, otherwise a save as someone who typed.
import * as Y from 'yjs'
import type { Fresh, Html, OwnerCore, SaveInput, SaveOutcome, Saved, Target } from '../owner/core'
import type { Holder } from '../saving/proxy'
import { forkOf } from '../text/fork'
import { changeOf } from '../saving/contributors'
import { below } from '../../co-editing/delete-sets'
import type { DeleteSet } from '../../co-editing/delete-sets'

export type Change = { html: Html } | { update: Uint8Array, strip?: DeleteSet } | undefined

export interface Edited {
  changed: boolean
  sv: Uint8Array
  edit: Uint8Array
  prior: Uint8Array
  state: Saved
}

const same = (one: Uint8Array, other: Uint8Array) => one.length === other.length && one.every((byte, at) => byte === other[at])

const taken = (core: OwnerCore, doc: Y.Doc): Saved => ({ y: Y.encodeStateAsUpdate(doc), snapshot: Y.snapshot(doc), html: core.texts.toHtml(doc) })

export const stateOf = (core: OwnerCore) => taken(core, core.room().doc)

export const inputOf = (state: Saved): SaveInput => ({ y: state.y, snapshot: Y.encodeSnapshot(state.snapshot), html: state.html })

export function since(...svs: Map<number, number>[]) {
  const clients = new Set(svs.flatMap(sv => [...sv.keys()]))
  return Y.encodeStateVector(new Map([...clients].map(client => [client, Math.min(...svs.map(sv => sv.get(client) ?? 0))])))
}

function stripOut(transaction: Y.Transaction, strip: DeleteSet) {
  const held = below(strip, Y.decodeStateVector(Y.encodeStateVector(transaction.doc)))
  Y.iterateDeletedStructs(transaction, held, struct => struct instanceof Y.Item && !struct.deleted && struct.delete(transaction))
}

function editIn(core: OwnerCore, doc: Y.Doc, transact: (make: (transaction: Y.Transaction) => void) => void, change: Change, from: Uint8Array, user?: string): Edited {
  let edited: Edited | undefined
  const was = Y.snapshot(doc)
  transact((transaction) => {
    const prior = Y.encodeSnapshot(was)
    const before = Y.encodeStateVector(doc)
    if (change && 'html' in change) {
      core.texts.toHtml(doc) === change.html || core.texts.replace(doc, change.html)
    }
    else if (change) {
      Y.applyUpdate(doc, change.update)
      change.strip && stripOut(transaction, change.strip)
    }
    const sv = Y.encodeStateVector(doc)
    edited = { changed: transaction.deleteSet.clients.size > 0 || !same(sv, before), sv, edit: Y.encodeStateAsUpdate(doc, from), prior, state: taken(core, doc) }
  })
  core.credit(changeOf(was, edited!.state.snapshot), user)
  return edited!
}

export const applyEdit = (core: OwnerCore, change: Change, from: Uint8Array, user?: string) => editIn(core, core.room().doc, make => core.entry.editIn(core.room(), make), change, from, user)

export function forkEdit(core: OwnerCore, change: Change, from: Uint8Array, user?: string) {
  const fork = forkOf(core.room().doc)
  const edited = editIn(core, fork, make => fork.transact(make, core.origin), change, from, user)
  fork.destroy()
  return edited
}

export function putEdit(core: OwnerCore, edited: Edited) {
  core.entry.edit(core.room(), edited.edit)
}

export async function saveEdit(core: OwnerCore, edited: Edited, holder?: Holder, apart = false): Promise<SaveOutcome> {
  const target = core.room().target
  if (edited.state.html !== target.html) {
    return core.save({ ...inputOf(edited.state), ...(apart && { edit: edited.edit }) }, holder)
  }
  const written = await core.writeRow(target, edited.state.y, target.html)
  const row = typeof written === 'string' ? undefined : written
  if (row || (apart && written === 'unknown')) {
    core.retarget(row ? { ...target, row } : target, { ...edited.state, html: target.html })
    return 'saved'
  }
  return 'failed'
}

export const targetOf = (core: OwnerCore, fresh: Extract<Fresh, { gone: false }>): Target => ({ iri: fresh.iri, draft: fresh.draft, publishable: core.room().target.publishable, version: fresh.version, html: fresh.html, row: fresh.row, unread: fresh.unread })
