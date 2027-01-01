// Runs a text's operations one at a time on its owner, each through the same steps: lock every window and server, cover their typing, save the cut, run the op's action, make its edit, keeping what a Delete's edit removed with that Delete, and save it, put it into the room only once saved unless it only takes typing out, and unlock with the edit itself, or with none and the target as it was when its save fails; an outside write of another version than the room's target is read again from the target first, one that is the room's own saved past is no change, the target moving on to it when it is newer, a Keep mine decided before the last op's edit reached its window, of a whole text decided before a Delete since, or not started within 8 s of being heard, fails at once, and one whose first save meets a change from outside fails as that change goes in, a refusal goes ahead of every op still waiting, with saves held while it waits, and one heard while an op is locked but before its save is taken into that op, its unlock sending what it took out apart from the base, which fails if its starter was refused, and an op its starter gave up on while queued is dropped; an outside op that takes nothing in goes first again after a wait, with saves held meanwhile while the room's target is already that write's version, and its owner stands down after the last try; an op whose owner's term ends stops at its next step, taking no answer that comes after.
import * as Y from 'yjs'
import { DELETED_SINCE, LATE, MISSED_AN_OP } from '../../co-editing/protocol'
import { lackedBy, minus } from '../../co-editing/delete-sets'
import type { Fresh, OwnerCore, Pipeline, Target } from '../owner/core'
import { latest, ReadFailed, settledRead } from '../owner/reads'
import type { Holder } from '../saving/proxy'
import type { Kind, OpContext, OpDescription, Started } from './op'
import { createQueue } from './queue'
import { acked, sendLock, waitUntil } from './lock'
import { cover } from './cover'
import { applyEdit, forkEdit, putEdit, saveEdit, since } from './edit'
import { Aborted, cutSave } from './cut'
import type { Change, Edited } from './edit'
import { unlock } from './unlock'
import { outsideWait, readAgain } from './again'
import { noticeOf } from './notice'
import { publishOp } from './ops/publish'
import { deleteDraftOp } from './ops/delete-draft'
import { restoreOp } from './ops/restore'
import { pastOfRoom } from '../saving/adopt'
import { movedOnly, outsideOp } from './ops/outside'
import { deletedSince, keepOp, missed } from './ops/keep'
import { refuseOp, withoutStalePutBacks, takeOut } from './ops/refuse'
import { goneOp } from './ops/gone'
import { Stopped } from '../owner/term'

const WORK_MS = 30_000
const KEEP_START_MS = 8000

type Outside = Extract<Fresh, { gone: false }>

const joined = (first: Edited | undefined, then: Edited): Edited => first?.changed ? { ...then, changed: true, prior: first.prior } : then

function keptRemoving(core: OwnerCore, opId: string, planned: Edited) {
  const at = core.deletes().find(one => one.opId === opId)
  at && core.deleted({ ...at, removed: Y.encodeSnapshot(Y.createSnapshot(minus(Y.decodeUpdate(planned.edit).ds, Y.decodeSnapshot(planned.prior).ds), new Map())) })
}

const takeOutOf = (taken: Edited | undefined) => Y.encodeSnapshot(Y.createSnapshot(taken?.changed ? lackedBy(taken.state.snapshot.ds, Y.decodeSnapshot(taken.prior).ds) : Y.createDeleteSet(), new Map()))

const namesDraft = (fresh: Outside) => typeof (fresh.item as { draftResource?: unknown } | undefined)?.draftResource === 'string'

export interface Run {
  started: Started
  acks: Map<string, { conns: Set<string>, sv: Map<number, number>, seen: Y.Snapshot[] }>
  done?: boolean
  left?: boolean
  edited: boolean
  folded?: { fresh: Outside, target: Target }
  poke: () => void
}

const OPS: Record<Kind, () => OpDescription> = { publish: publishOp, delete: deleteDraftOp, restore: restoreOp, outside: outsideOp, keep: keepOp, refuse: refuseOp, gone: goneOp }

export function createPipeline(core: OwnerCore): Pipeline {
  const queue = createQueue(core.clock)
  const seen = new Set<string>()
  const waiting = new Map<string, Started>()
  let running: Run | undefined
  let last: Edited | undefined
  let loaded: Uint8Array = new Uint8Array()
  let notice: Pipeline['notice']
  let made = 0

  const refusing = () => queue.waiting(job => !!job.urgent)
  const onTarget = (outside?: Outside) => !!outside && outside.iri === core.room().target.iri && outside.version <= core.room().target.version
  const holding = () => refusing() || onTarget(waiting.get('outside')?.outside)
  const fail = (started: Started, reason: string) => {
    started.conn && core.send({ type: 'fail', opId: started.opId, reason })
  }
  const holderFor = (started: Started): Holder | undefined => started.kind === 'keep' && started.server && started.conn ? { server: started.server, conn: started.conn } : core.typist()

  function held(fresh: Outside) {
    const { target, saved } = core.room()
    return fresh.iri === target.iri && fresh.version <= target.version && fresh.html === saved.html && target.row?.forVersion === fresh.version && target.row.htmlHash === core.texts.hash(fresh.html)
  }

  function pastOf(fresh: Outside) {
    const past = pastOfRoom(fresh, core.room(), core.texts.hash)
    past?.moved && core.retarget(past.target, past.saved)
    return !!past
  }

  function takeIn(started: Started, from: Uint8Array) {
    let taken: Edited | undefined
    let starter = false
    waiting.forEach((queued, key) => {
      if (!queued.refused) {
        return
      }
      waiting.delete(key)
      queue.drop(job => job.id === queued.opId)
      withoutStalePutBacks(queued.refused, last, loaded)
      starter ||= queued.refused.conn === started.conn
      const change = takeOut(core, queued.refused)
      change && (taken = joined(taken, applyEdit(core, change, from)))
    })
    taken?.changed && (last = taken)
    return { taken, starter }
  }

  function goOnce(run: Run) {
    let going: Promise<boolean> | undefined
    return () => going ??= (async () => {
      core.term.check()
      core.send({ type: 'go', opId: run.started.opId })
      await waitUntil(core.clock, run, WORK_MS, () => run.done !== undefined)
      return run.done === true
    })()
  }

  async function run(started: Started) {
    const desc = OPS[started.kind]()
    core.term.check()
    if ((started.kind === 'publish' || started.kind === 'delete') && !core.room().target.publishable) {
      return fail(started, 'not publishable')
    }
    if (started.op?.kind === 'keep' && missed(started.op.seen, last)) {
      return fail(started, MISSED_AN_OP)
    }
    if (started.op?.kind === 'keep' && deletedSince(started.op, core.deletes())) {
      return fail(started, DELETED_SINCE)
    }
    if (started.kind === 'keep' && core.clock.now() - (started.heard ?? core.clock.now()) > KEEP_START_MS) {
      return fail(started, LATE)
    }
    started.refused && withoutStalePutBacks(started.refused, last, loaded)
    if (started.outside) {
      const settled = await settle(started, started.outside)
      if (settled !== 'run') {
        return settled === 'again' ? again(started) : core.hold(refusing())
      }
    }
    const edited = await locked(started, desc)
    started.kind === 'outside' && !edited && again(started)
  }

  async function settle(started: Started, outside: Outside): Promise<'run' | 'none' | 'again'> {
    try {
      started.tries && await new Promise(resolve => core.clock.after(outsideWait(started.tries!)!, () => resolve(undefined)))
      if (started.tries || outside.iri !== core.room().target.iri || namesDraft(outside)) {
        const fresh = await settledRead(core.room, iri => latest(core.fresh, iri, core.text.iri).then(read => read.fresh))
        if (!fresh || fresh.gone) {
          fresh && addGone()
          return 'none'
        }
        started.outside = outside = fresh
      }
      return held(outside) || pastOf(outside) || await movedOnly(core, outside) ? 'none' : 'run'
    }
    catch {
      return 'again'
    }
  }

  function again(started: Started) {
    core.term.check()
    core.hold(onTarget(started.outside) || refusing())
    const tries = (started.tries ?? 0) + 1
    if (outsideWait(tries) === undefined) {
      core.log('given up', { op: started.opId, kind: started.kind })
      core.standDown()
      return
    }
    add({ opId: nextId('outside'), kind: 'outside', outside: started.outside, tries }, 'outside', true)
  }

  async function locked(started: Started, desc: OpDescription): Promise<boolean> {
    const current: Run = { started, acks: new Map(), edited: false, poke: () => {} }
    running = current
    core.hold(true)
    let stopLock: (() => void) | undefined
    let from: Uint8Array | undefined
    let edited: Edited | undefined
    let ops = 0
    let base = Y.encodeSnapshot(core.room().saved.snapshot)
    let said: string | undefined
    let reason: string | undefined
    let landed = true
    let taken: Edited | undefined
    try {
      ops = await core.nextOps()
      core.term.check()
      const atLock = Y.decodeStateVector(Y.encodeStateVector(core.room().doc))
      from = Y.encodeStateVector(atLock)
      stopLock = sendLock(core, current)
      core.log('lock', { op: started.opId, kind: started.kind })
      if (!await acked(core, current)) {
        throw new Aborted('unanswered')
      }
      await cover(core, current)
      from = since(atLock, ...[...current.acks.values()].map(ack => ack.sv))
      const takenIn = takeIn(started, from)
      taken = takenIn.taken
      if (takenIn.starter) {
        throw new Aborted('refused')
      }
      const ctx: OpContext = { core, started, ops, cut: await cutSave(core, current, desc, addGone), go: goOnce(current), gaveUp: () => current.done === false && !current.left }
      const settled = core.room().target
      base = Y.encodeSnapshot(core.room().saved.snapshot)
      await desc.before?.(ctx)
      const ok = desc.action === 'go' ? await ctx.go() : true
      core.term.check()
      ok || await desc.failed?.(ctx, current.done !== undefined)
      if (!ok && current.done === undefined) {
        throw new Aborted('undone')
      }
      const untouched = core.room().target
      const own: Change = ok ? await desc.edit(ctx) : undefined
      const moved = core.room().target
      const folded = !own && current.folded && core.room().target === current.folded.target ? current.folded.fresh : undefined
      core.term.check()
      current.edited = true
      const planned = (desc.takesOutTyping ? applyEdit : forkEdit)(core, own ?? (folded && { html: folded.html }), from, started.kind === 'keep' && own ? started.user : undefined)
      const forked = planned.changed && !desc.takesOutTyping
      desc.deletedDraft?.() && keptRemoving(core, started.opId, planned)
      if (planned.changed || taken?.changed || core.room().target !== settled || current.folded) {
        landed = ['saved', 'nothing'].includes(await saveEdit(core, planned, holderFor(started), forked))
      }
      core.term.check()
      if (forked) {
        if (!landed) {
          core.room().target === moved && core.retarget(untouched)
          throw new Aborted('unsaved')
        }
        putEdit(core, planned)
      }
      edited = joined(taken, planned)
      edited.changed && (last = edited)
      await desc.after?.(ctx)
      said = desc.notice(ctx) ?? (folded && edited.changed ? noticeOf('outside') : undefined)
    }
    catch (error) {
      reason = error instanceof Stopped ? 'stood down' : error instanceof Aborted ? error.message : error instanceof ReadFailed ? 'unreadable' : 'failed'
    }
    finally {
      stopLock?.()
      core.hold(holding())
      running = undefined
    }
    reason && core.log('abort', { op: started.opId, kind: started.kind, reason })
    core.term.check()
    reason === 'unsaved' && started.kind !== 'outside' && readAgain(core, addOutside, addGone)
    if (!stopLock || !from) {
      fail(started, reason ?? 'failed')
      return false
    }
    const deletedDraft = !!edited && !!desc.deletedDraft?.()
    if (!edited) {
      fail(started, reason ?? 'failed')
    }
    else {
      notice = said ? { text: said, opId: started.opId } : undefined
      started.kind === 'keep' && (!landed || current.folded) && fail(started, 'unsaved')
    }
    unlock(core, { opId: started.opId, ops, edited: edited ?? joined(taken, applyEdit(core, undefined, from)), base, takeOut: takeOutOf(taken), notice: edited && said, deleted: deletedDraft })
    core.log('unlock', { op: started.opId, kind: started.kind })
    edited && desc.readOnly && core.send({ type: 'gone' })
    return !!edited
  }

  function add(started: Started, key?: string, first = false) {
    if (seen.has(started.opId)) {
      return
    }
    seen.add(started.opId)
    key && waiting.set(key, started)
    const leave = () => key && waiting.get(key) === started && waiting.delete(key)
    queue.add({
      id: started.opId,
      patient: !started.conn,
      urgent: started.kind === 'refuse',
      run: () => {
        leave()
        return run(started)
      },
      fail: (reason) => {
        leave()
        fail(started, reason)
      },
    }, first)
  }

  const nextId = (kind: Kind) => `${kind} ${core.clock.now()} ${++made}`

  function addOutside(fresh: Outside, first = false) {
    const queued = waiting.get('outside')
    queued ? queued.outside = fresh : add({ opId: nextId('outside'), kind: 'outside', outside: fresh }, 'outside', first)
  }

  function addGone() {
    waiting.has('gone') || running?.started.kind === 'gone' || add({ opId: nextId('gone'), kind: 'gone' }, 'gone')
  }

  return {
    start(message) {
      add({ opId: message.opId, kind: message.op.kind, op: message.op, server: message.server, conn: message.conn, person: message.person, user: message.user, heard: core.clock.now() }, `start ${message.opId}`)
    },
    heard(message) {
      const queued = waiting.get(`start ${message.opId}`)
      if (message.type === 'done' && !message.ok && queued?.person === message.person) {
        waiting.delete(`start ${message.opId}`)
        queue.drop(job => job.id === message.opId)
        return fail(queued, 'done')
      }
      const run = running
      if (!run || message.opId !== run.started.opId) {
        return
      }
      if (message.type === 'ack') {
        let sv: Map<number, number>
        let seen: Y.Snapshot
        try {
          sv = Y.decodeStateVector(message.sv)
          seen = Y.decodeSnapshot(message.seen)
        }
        catch {
          return
        }
        const known = run.acks.get(message.server)
        const merged = new Map(known?.sv)
        sv.forEach((clock, client) => merged.set(client, Math.max(clock, merged.get(client) ?? 0)))
        run.acks.set(message.server, { conns: new Set([...known?.conns ?? [], ...message.conns]), sv: merged, seen: [...known?.seen ?? [], seen] })
      }
      else if (message.person === run.started.person && run.done === undefined) {
        run.done = message.ok
        run.left = message.left
      }
      run.poke()
    },
    outside(fresh) {
      const now = running
      if (now?.started.kind === 'outside' && !now.edited) {
        now.started.outside = fresh
      }
      else {
        addOutside(fresh)
      }
    },
    gone: addGone,
    refuse(conn, clientIds, undo, seen, copies = [], why = 'refused') {
      const queued = waiting.get(`refuse ${conn}`)?.refused
      if (!queued) {
        add({ opId: nextId('refuse'), kind: 'refuse', refused: { conn, clientIds, undo, seen: [seen], copies, why } }, `refuse ${conn}`)
        refusing() && core.hold(true)
        return
      }
      queued.seen.push(seen)
      queued.copies = [...queued.copies, ...copies]
      queued.clientIds = [...new Set([...queued.clientIds, ...clientIds])]
      queued.undo = [queued.undo, undo].filter(update => update.length).reduce((all, update) => all.length ? Y.mergeUpdates([all, update]) : update, new Uint8Array())
    },
    open(outside) {
      loaded = core.room().saved.y
      outside && addOutside(outside, true)
      queue.open()
    },
    stop: reason => queue.stop(reason),
    get running() {
      return !!running
    },
    get notice() {
      return notice
    },
  }
}
