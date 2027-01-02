// Makes an operation's change as one transaction through the text's room entry, taking out again any copies it puts back that it is told to, and, for a new HTML, first what it is told to take out, in the text's room or in a copy of it to go into the room once saved, written under an ID below every issued one, takes in that same step what the unlock carries and the save needs, credits it to nobody, and saves it: a row write when it holds its target's stored text, in whatever form the API stored it, a copy's taken as saved unless that write was refused, otherwise a save as someone who typed.
import * as Y from 'yjs'
import type { Fresh, Html, OwnerCore, SaveInput, SaveOutcome, Saved, Target } from '../owner/core'
import type { Holder } from '../saving/proxy'
import { belowIssued, forkOf } from '../text/fork'
import { changeOf } from '../saving/contributors'
import { below } from '../../co-editing/delete-sets'
import type { DeleteSet } from '../../co-editing/delete-sets'

export type Change = { html: Html, strip?: DeleteSet } | { update?: Uint8Array, strip?: DeleteSet } | undefined

export interface Edited {
  changed: boolean
  sv: Uint8Array
  edit: Uint8Array
  prior: Uint8Array
  state: Saved
}

const sameBytes = (one: Uint8Array, other: Uint8Array) => one.length === other.length && one.every((byte, at) => byte === other[at])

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

function editIn(core: OwnerCore, into: { doc: Y.Doc }, change: Change, from: Uint8Array): Edited {
  const { doc } = into
  const was = Y.snapshot(doc)
  const before = Y.encodeStateVector(doc)
  const edited = core.entry.editIn(into, (transaction): Edited => {
    const html = change && 'html' in change ? change.html : undefined
    if (html === undefined || core.texts.toHtml(doc) !== html) {
      change?.strip && stripOut(transaction, change.strip)
      html === undefined || core.texts.replace(doc, html)
    }
    const sv = Y.encodeStateVector(doc)
    return { changed: transaction.deleteSet.clients.size > 0 || !sameBytes(sv, before), sv, edit: Y.encodeStateAsUpdate(doc, from), prior: Y.encodeSnapshot(was), state: taken(core, doc) }
  }, change && 'update' in change ? change.update : undefined)
  core.credit(changeOf(was, edited.state.snapshot))
  return edited
}

export const applyEdit = (core: OwnerCore, change: Change, from: Uint8Array) => editIn(core, core.room(), change, from)

export function forkEdit(core: OwnerCore, change: Change, from: Uint8Array) {
  const fork = forkOf(core.room().doc, belowIssued(core.room().doc))
  const edited = editIn(core, { doc: fork }, change, from)
  fork.destroy()
  return edited
}

export function putEdit(core: OwnerCore, edited: Edited) {
  core.entry.edit(core.room(), edited.edit)
}

export async function saveEdit(core: OwnerCore, edited: Edited, holder?: Holder, apart = false): Promise<SaveOutcome> {
  const target = core.room().target
  if (!core.texts.same(edited.state.html, target.html)) {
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
