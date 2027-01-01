// Keep mine: puts the text a window held at the lock back into the room as an edit for everyone, saved as that person, with "X kept their version", or, for keys held through a Delete that name the text they were typed onto, only those keys onto the text as it is now, falling back to the whole text when they can't go in that way, or, for a window's own update, only that update and any keys typed onto the text with it in, failing as unplaced when they can't go in, unless the window gave up on it before its edit, or decided it before the last op's edit reached it, a whole text before a Delete since, or naming no op count after any, or before a change from outside its first save met.
import * as Y from 'yjs'
import { copyOf } from '../../../co-editing/copy'
import { anyDeleted } from '../../../co-editing/delete-sets'
import { UNPLACED } from '../../../co-editing/protocol'
import type { DeletedAt, Operation } from '../../../co-editing/protocol'
import { forkOf } from '../../text/fork'
import { keysOnto } from '../../text/keys-onto'
import type { KeysOnto } from '../../text/keys-onto'
import { ownOnto } from '../../text/own-onto'
import { Aborted } from '../cut'
import type { Edited } from '../edit'
import type { OpDescription } from '../op'
import type { Html, OwnerCore, OwnerTexts } from '../../owner/core'
import { nameFor, noticeOf } from '../notice'

type KeepOp = Extract<Operation, { kind: 'keep' }>

export function missed(seen: Uint8Array, last: Edited | undefined) {
  if (!last) {
    return false
  }
  let window: Y.Snapshot
  try {
    window = Y.decodeSnapshot(seen)
  }
  catch {
    return true
  }
  const prior = Y.decodeSnapshot(last.prior)
  const after = last.state.snapshot
  return [...after.sv].some(([client, clock]) => clock > (prior.sv.get(client) ?? 0) && (window.sv.get(client) ?? 0) < clock)
    || anyDeleted(after.ds, id => !Y.isDeleted(prior.ds, id) && !Y.isDeleted(window.ds, id))
}

export function deletedSince(op: KeepOp, deletes: readonly DeletedAt[]) {
  const at = op.at ?? 0
  return !op.onto && !op.own && deletes.some(one => one.ops > at)
}

function withOwn(room: Y.Doc, own: Uint8Array, onto: Uint8Array | undefined, html: Html, texts: Pick<OwnerTexts, 'replace'>): KeysOnto {
  const placed = ownOnto(room, own)
  if (!placed || !onto) {
    return placed
  }
  const base = placed === 'held' ? room : copyOf(room, placed.update)
  const keys = keysOnto(base, onto, html, texts)
  base === room || base.destroy()
  const parts = keys && [placed, keys].flatMap(part => part === 'held' ? [] : [part.update])
  return !parts ? undefined : parts.length ? { update: Y.mergeUpdates(parts) } : 'held'
}

function htmlWith(core: OwnerCore, update: Uint8Array) {
  const copy = copyOf(core.room().doc, update)
  const html = core.texts.toHtml(copy)
  copy.destroy()
  return html
}

export function keepOp(): OpDescription {
  let kept = false
  let name: string | undefined
  return {
    kind: 'keep',
    saveFirst: true,
    action: 'none',
    async edit({ core, started, cut, gaveUp }) {
      if (gaveUp()) {
        throw new Aborted('done')
      }
      if (started.op?.kind !== 'keep' || !cut.landed) {
        return undefined
      }
      const { op } = started
      const copy = forkOf(op.update)
      const html = core.texts.toHtml(copy)
      copy.destroy()
      const keys = op.own ? withOwn(core.room().doc, op.own, op.onto, html, core.texts) : op.onto && keysOnto(core.room().doc, op.onto, html, core.texts)
      if (op.own && !keys) {
        throw new Aborted(UNPLACED)
      }
      if (keys === 'held') {
        return undefined
      }
      const now = core.texts.toHtml(core.room().doc)
      kept = (keys ? htmlWith(core, keys.update) : html) !== now
      return kept ? keys ?? { html } : undefined
    },
    async after({ core }) {
      name = kept ? await nameFor(core) : undefined
    },
    notice: () => kept ? noticeOf('keep', name) : undefined,
  }
}
