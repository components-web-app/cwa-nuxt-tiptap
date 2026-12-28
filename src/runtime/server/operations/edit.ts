// Makes an operation's change as one transaction, in the text's room under the owner's origin or in a copy of it to go into the room once saved, takes in that same step what the unlock carries and the save needs, and saves it: a row write when it holds its target's stored text, a copy's taken as saved unless that write was refused, otherwise a save as someone who typed.
import * as Y from 'yjs'
import type { Fresh, Html, OwnerCore, SaveInput, SaveOutcome, Saved, Target } from '../owner/core'
import type { Holder } from '../saving/proxy'
import { newClientId } from '../access/grants'

export type Change = { html: Html } | { update: Uint8Array } | undefined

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

function editIn(core: OwnerCore, doc: Y.Doc, change: Change, from: Uint8Array): Edited {
  let edited: Edited | undefined
  doc.transact((transaction) => {
    const prior = Y.encodeSnapshot(Y.snapshot(doc))
    const before = Y.encodeStateVector(doc)
    if (change && 'html' in change) {
      core.texts.toHtml(doc) === change.html || core.texts.replace(doc, change.html)
    }
    else if (change) {
      Y.applyUpdate(doc, change.update)
    }
    const sv = Y.encodeStateVector(doc)
    edited = { changed: transaction.deleteSet.clients.size > 0 || !same(sv, before), sv, edit: Y.encodeStateAsUpdate(doc, from), prior, state: taken(core, doc) }
  }, core.origin)
  return edited!
}

export const applyEdit = (core: OwnerCore, change: Change, from: Uint8Array) => editIn(core, core.room().doc, change, from)

export function forkEdit(core: OwnerCore, change: Change, from: Uint8Array) {
  const fork = new Y.Doc({ gc: false })
  fork.clientID = newClientId()
  Y.applyUpdate(fork, Y.encodeStateAsUpdate(core.room().doc))
  const edited = editIn(core, fork, change, from)
  fork.destroy()
  return edited
}

export function putEdit(core: OwnerCore, edited: Edited) {
  Y.applyUpdate(core.room().doc, edited.edit, core.origin)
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

export function rebuilt(core: OwnerCore, y: Uint8Array, html: Html) {
  const doc = new Y.Doc({ gc: false })
  Y.applyUpdate(doc, y)
  doc.transact(() => core.texts.toHtml(doc) === html || core.texts.replace(doc, html), core.origin)
  const update = Y.encodeStateAsUpdate(doc)
  doc.destroy()
  return update
}
