// Runs each operation on a text through its steps on the owner: lock the rooms it affects, wait for every window's typing or 1.5 s, cut and save the cut, do the work, seed each version that moved from its stored state, and unlock with each window's base and a notice. A refused typist's unsaved changes are taken out here too, on a copy of the cut, an outside write is read first: one that left the HTML as stored only moves forVersion, with no lock, and the live version's first edit is handed to a new draft, whose arrival moves the live version's windows onto it.
import * as Y from 'yjs'
import type { Messages, Operation } from '../../co-editing/protocol'
import { parseRoom } from '../../co-editing/room-name'
import { encodeStateBlob } from '../text/state-blob'
import { readRow } from '../text/state-row'
import type { Row } from '../text/state-row'
import { snapshotOf } from '../saving/save'
import type { Answer, OwnerRequest } from '../linking/relay-write'
import type { Holder } from '../saving/proxy'
import type { Clock } from '../owning/ports'
import type { Text } from '../owning/names'
import { createQueue } from './queue'
import { seedFrom } from './seed'
import type { SeedTexts } from './seed'
import { nameIn, noticeOf } from './notice'
import type { NoticeKind } from './notice'

export const WAIT_MS = 1500
export const LOCK_RENEW_MS = 5000
export const LOCK_UNTIL_MS = 20_000
export const WORK_MS = 30_000
export const CUT_SAVE_MS = 10_000
export const RETRY_MS = 2000
const SEED_TRIES = 3

type Html = string | null
type Op = Messages['op']
export type OpBody = Op extends infer M ? M extends Op ? Omit<M, 'term'> : never : never

export type Kind = Operation['kind'] | 'outside' | 'refuse'
export type Started = { opId: string, kind: Kind, op?: Operation, iri?: string, server?: string, conn?: string, person?: string, refused?: { room: string, clientIds: number[], undo: Uint8Array } }

export interface OpVersion {
  iri: string
  room: string
  epoch: number
  live: boolean
  published: boolean
  publishable: boolean
  beside?: string
  doc: Y.Doc
  component: { version: number, html: Html }
  row: Row | undefined
  saved: { y: Uint8Array, snapshot: Y.Snapshot }
}

export type Fresh = { gone: true } | { gone?: false, row: Row | undefined, version: number, html: Html, draft?: string, item?: unknown }

export type CutOutcome = 'saved' | 'nothing' | 'unsaved' | 'outside' | 'moved' | 'stopped' | 'failed' | 'drafts' | 'drafted'

export interface PipelineCore {
  text: Text
  server: string
  clock: Clock
  texts: SeedTexts & { hash: (html: Html) => string }
  origin: unknown
  acting: () => boolean
  term: () => number
  send: (message: OpBody) => void
  versions: () => OpVersion[]
  present: () => string[]
  hold: (version: OpVersion, on: boolean) => void
  save: (version: OpVersion, source: Y.Doc, holder?: Holder) => Promise<CutOutcome>
  draft: (version: OpVersion, source: Y.Doc, holder?: Holder) => Promise<{ outcome: CutOutcome, made?: { iri: string, y: Uint8Array } }>
  adoptDraft: (iri: string) => Promise<OpVersion | undefined>
  reportSaved: (rooms: string[], item: unknown) => void
  typed: (version: OpVersion) => boolean
  fresh: (version: OpVersion) => Promise<Fresh | undefined>
  request: (build: OwnerRequest, iri: string) => Promise<Answer>
  advance: (version: OpVersion, next: { epoch: number, y: Uint8Array, row: Row, component: { version: number, html: Html }, beside?: string }) => Promise<void>
  retire: (version: OpVersion, to?: string) => void
  outside: (iri: string) => void
  adopt: (version: OpVersion, row: Row, component: { version: number, html: Html }) => void
  spend: (version: OpVersion, fresh: Extract<Fresh, { version: number }> | undefined, moved: boolean) => void
  unspend: (version: OpVersion) => void
  log?: (event: string, fields?: Record<string, string | number | boolean | undefined>) => void
}

interface Running {
  started: Started
  rooms: Map<string, OpVersion>
  acks: Map<string, Set<string>>
  replies: Map<string, { room: string, update: Uint8Array }>
  cut: boolean
  priors?: Record<string, Uint8Array>
  drafted?: boolean
  moved?: boolean
  movedTo?: string
  reads?: Map<OpVersion, Fresh | undefined>
  done?: boolean
  poke: () => void
}

class Aborted extends Error {}

const ok = (answer: Answer) => answer.status >= 200 && answer.status < 300
const OUTSIDE = 'outside '
const refuseOf = (iri: string) => `refuse ${iri} `
const movedOf = (iri: string) => `moved ${iri} `
const handoffOf = (iri: string) => `handoff ${iri} `

function descends(y: Uint8Array, from: Y.Snapshot) {
  const sv = Y.decodeStateVector(Y.encodeStateVectorFromUpdate(y))
  return [...from.sv].every(([client, clock]) => (sv.get(client) ?? 0) >= clock)
}

export function createPipeline(core: PipelineCore) {
  const queue = createQueue(core.clock)
  const seen = new Set<string>()
  const early = new Map<string, boolean>()
  let outsides = 0
  const refusing = new Map<string, Started>()
  const handoffs = new Map<string, { made: Promise<boolean>, settle: (made: boolean) => void }>()
  const backoff = new Map<Kind, { at: number, timer?: () => void }>()
  let running: Running | undefined

  function waitFor(ms: number, ready: () => boolean) {
    return new Promise<boolean>((resolve) => {
      if (ready()) {
        resolve(true)
        return
      }
      const cancel = core.clock.after(ms, () => finish(false))
      function finish(value: boolean) {
        cancel()
        running && (running.poke = () => {})
        resolve(value)
      }
      running!.poke = () => ready() && finish(true)
    })
  }

  function affected(started: Started) {
    const all = core.versions()
    const byIri = (iri?: string) => all.filter(version => version.iri === iri)
    switch (started.kind) {
      case 'publish':
        return all
      case 'delete':
        return started.op && 'targetIri' in started.op && started.op.targetIri === core.text.iri ? all : byIri(started.op && 'targetIri' in started.op ? started.op.targetIri : undefined)
      case 'restore':
        return byIri(started.op && 'targetIri' in started.op ? started.op.targetIri : undefined)
      case 'refuse':
        return all.filter(version => version.room === started.refused?.room)
      case 'keep':
        return byIri(started.op && 'room' in started.op ? parseRoom(started.op.room)?.iri : undefined)
      case 'handoff':
        return byIri(core.text.iri).filter(version => version.publishable && !version.published && !all.some(other => !other.live))
      case 'moved':
        return byIri(started.op && 'room' in started.op ? parseRoom(started.op.room)?.iri : core.text.iri).filter(version => version.live && (started.op || !version.published))
      default:
        return []
    }
  }

  function failStarter(started: Started, reason: string) {
    started.conn && core.send({ type: 'fail', opId: started.opId, reason })
  }

  function lockMessage(run: Running) {
    return { type: 'lock' as const, opId: run.started.opId, rooms: Object.fromEntries([...run.rooms].map(([room, version]) => [room, Y.encodeStateVector(version.doc)])), until: core.clock.now() + LOCK_UNTIL_MS }
  }

  function complete(run: Running) {
    const servers = core.present()
    return servers.every(server => run.acks.has(server)) && [...run.acks.values()].every(conns => [...conns].every(conn => run.replies.has(conn)))
  }

  function acting() {
    if (!core.acting()) {
      throw new Aborted('stood down')
    }
  }

  function unlockSame(run: Running) {
    core.send({ type: 'unlock', opId: run.started.opId, epochs: Object.fromEntries([...run.rooms].map(([room, version]) => [room, version.epoch])), bases: Object.fromEntries([...run.rooms].map(([room, version]) => [room, Y.encodeSnapshot(version.saved.snapshot)])) })
  }

  async function cutAndSave(run: Running) {
    const unreplied = [...run.acks.values()].flatMap(conns => [...conns]).filter(conn => !run.replies.has(conn))
    run.cut = true
    run.rooms.forEach(version => core.unspend(version))
    unreplied.length && core.send({ type: 'cut', opId: run.started.opId, conns: unreplied })
    run.replies.forEach(({ room, update }) => {
      const version = run.rooms.get(room)
      version && Y.applyUpdate(version.doc, update, core.origin)
    })
    core.log?.('cut', { op: run.started.opId, cut: unreplied.length })
    if (['outside', 'refuse', 'handoff', 'moved'].includes(run.started.kind)) {
      return false
    }
    let folded = false
    for (const version of run.rooms.values()) {
      const cut = new Y.Doc({ gc: false })
      Y.applyUpdate(cut, Y.encodeStateAsUpdate(version.doc))
      const outcome = await Promise.race([core.save(version, cut), new Promise<CutOutcome>(resolve => core.clock.after(CUT_SAVE_MS, () => resolve('failed')))])
      cut.destroy()
      if (outcome === 'outside') {
        if (run.started.kind === 'keep') {
          core.outside(version.iri)
          throw new Aborted('outside')
        }
        folded = true
        continue
      }
      if (outcome !== 'saved' && outcome !== 'nothing') {
        throw new Aborted(outcome)
      }
    }
    return folded
  }

  async function refuse(run: Running, refused: NonNullable<Started['refused']>) {
    const version = [...run.rooms.values()][0]!
    if (!refused.undo.length) {
      return false
    }
    const doc = new Y.Doc({ gc: false })
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(version.doc))
    Y.applyUpdate(doc, refused.undo, core.origin)
    acting()
    const outcome = core.typed(version) ? await core.save(version, doc) : 'nothing'
    doc.destroy()
    if (outcome === 'stopped') {
      throw new Aborted(outcome)
    }
    return true
  }

  async function draft(run: Running, version: OpVersion, doc: Y.Doc, holder?: Holder) {
    acting()
    const { outcome, made } = await core.draft(version, doc, holder)
    run.drafted = !!made
    if (!['saved', 'nothing', 'drafted', 'moved'].includes(outcome)) {
      throw new Aborted(outcome)
    }
  }

  async function work(run: Running) {
    const { started } = run
    if (started.kind === 'refuse' && started.refused) {
      return refuse(run, started.refused)
    }
    if (started.kind === 'handoff') {
      const version = [...run.rooms.values()][0]!
      const cut = new Y.Doc({ gc: false })
      Y.applyUpdate(cut, Y.encodeStateAsUpdate(version.doc))
      await draft(run, version, cut).finally(() => cut.destroy())
      return false
    }
    if (started.kind === 'publish' || started.kind === 'delete' || started.kind === 'restore') {
      acting()
      if (run.done === undefined) {
        core.send({ type: 'go', opId: started.opId })
        await waitFor(WORK_MS, () => run.done !== undefined)
      }
      return false
    }
    if (started.kind === 'keep' && started.op?.kind === 'keep' && started.server && started.conn) {
      const version = [...run.rooms.values()][0]!
      const kept = new Y.Doc({ gc: false })
      Y.applyUpdate(kept, started.op.update)
      const html = core.texts.toHtml(kept)
      kept.destroy()
      const doc = new Y.Doc({ gc: false })
      Y.applyUpdate(doc, version.saved.y)
      core.texts.toHtml(doc) === html || doc.transact(() => core.texts.replace(doc, html))
      acting()
      const holder = { server: started.server, conn: started.conn }
      const outcome = await core.save(version, doc, holder)
      outcome === 'drafts' && await draft(run, version, doc, holder)
      doc.destroy()
      if (outcome !== 'saved' && outcome !== 'nothing' && outcome !== 'drafts') {
        throw new Aborted(outcome)
      }
    }
    return false
  }

  async function writeSeed(version: OpVersion, fresh: Extract<Fresh, { version: number }>, y: Uint8Array, epoch: number, beside?: string) {
    const state = encodeStateBlob({ y, epoch, term: core.term(), beside })
    const body = { state, htmlHash: core.texts.hash(fresh.html), forVersion: fresh.version }
    let row = fresh.row
    for (let tries = 0; tries < SEED_TRIES; tries++) {
      acting()
      if (row && row.term > core.term()) {
        throw new Aborted('stood down')
      }
      const answer = row
        ? await core.request({ kind: 'writeRow', iri: version.iri, row: row.iri, ifMatch: `"${row.version}"`, background: true, body }, version.iri)
        : await core.request({ kind: 'createRow', iri: version.iri, background: true, body }, version.iri)
      const written = ok(answer) ? readRow(answer.body) : undefined
      if (written) {
        return written
      }
      const again = await core.fresh(version)
      if (!again || again.gone) {
        return undefined
      }
      if (again.row?.state === state) {
        return again.row
      }
      row = again.row
    }
    return undefined
  }

  async function nameFor(iri: string) {
    const answer: Answer = await core.request({ kind: 'history', iri, background: true }, iri).catch(() => ({ status: 0 }))
    return ok(answer) ? nameIn(answer.body) : undefined
  }

  async function moveToDraft(run: Running, room: string, live: OpVersion, fresh: Extract<Fresh, { version: number }>, iri: string) {
    const { started } = run
    const before = live.saved
    const draft = await core.adoptDraft(iri)
    if (!draft) {
      throw new Aborted('gone')
    }
    acting()
    const epoch = Math.max(fresh.row?.epoch ?? 0, live.epoch) + 1
    const y = seedFrom(fresh.row?.y ?? live.saved.y, fresh.html, core.texts)
    const row = await writeSeed(live, fresh, y, epoch, iri)
    if (row) {
      await core.advance(live, { epoch, y, row, component: { version: fresh.version, html: fresh.html }, beside: iri })
      run.movedTo = iri
    }
    run.moved = true
    const base = Y.encodeSnapshot(descends(draft.saved.y, before.snapshot) ? draft.saved.snapshot : before.snapshot)
    const notice = started.kind === 'keep' ? noticeOf('keep', await nameFor(iri)) : undefined
    core.send({ type: 'unlock', opId: started.opId, epochs: { [room]: draft.epoch }, bases: { [room]: base }, ...(run.priors && { priors: run.priors }), name: iri, ...(notice && { notice }), ...(started.person && { actor: started.person }), ...(row && { advanced: { [live.iri]: epoch } }) })
    core.log?.('unlock', { op: started.opId })
    return undefined
  }

  async function after(run: Running, cutVersions: Map<OpVersion, number>, folded: boolean) {
    const { started } = run
    const reads = new Map<OpVersion, Fresh | undefined>()
    for (const version of run.rooms.values()) {
      reads.set(version, await core.fresh(version))
    }
    run.reads = reads
    const moving = [...run.rooms].find(([, version]) => version.live)
    const movingFresh = moving && reads.get(moving[1])
    if ((started.kind === 'handoff' || started.kind === 'moved' || run.drafted) && moving && movingFresh && !movingFresh.gone && movingFresh.draft && movingFresh.draft !== moving[1].beside && ![...reads].some(([version, fresh]) => version.iri === movingFresh.draft && fresh?.gone)) {
      return moveToDraft(run, moving[0], moving[1], movingFresh, movingFresh.draft)
    }
    const changed = (version: OpVersion) => {
      const fresh = reads.get(version)
      return !!fresh && (fresh.gone || folded || fresh.version !== cutVersions.get(version))
    }
    if (!folded && ![...run.rooms.values()].some(changed)) {
      unlockSame(run)
      return started.kind === 'keep' ? 'kept nothing' : undefined
    }
    acting()
    const epochs: Record<string, number> = {}
    const bases: Record<string, Uint8Array> = {}
    const live = [...run.rooms.values()].find(version => version.iri === core.text.iri)
    const liveFresh = live && reads.get(live)
    const liveGone = !!liveFresh?.gone
    const surviving = [...run.rooms.values()].filter(version => !reads.get(version)?.gone)
    for (const version of surviving) {
      const fresh = reads.get(version) as Extract<Fresh, { version: number }> | undefined
      if (!fresh || !changed(version)) {
        epochs[version.room] = version.epoch
        bases[version.room] = Y.encodeSnapshot(version.saved.snapshot)
        continue
      }
      const stored = fresh.row?.y ?? version.saved.y
      const epoch = Math.max(fresh.row?.epoch ?? 0, version.epoch) + 1
      const y = seedFrom(stored, fresh.html, core.texts)
      const beside = version.live && fresh.draft && fresh.draft === version.beside ? version.beside : undefined
      const row = await writeSeed(version, fresh, y, epoch, beside)
      if (!row) {
        epochs[version.room] = version.epoch
        bases[version.room] = Y.encodeSnapshot(version.saved.snapshot)
        core.outside(version.iri)
        continue
      }
      epochs[version.room] = epoch
      bases[version.room] = Y.encodeSnapshot(snapshotOf(stored))
      core.log?.('seed', { op: started.opId, epoch })
      await core.advance(version, { epoch, y, row, component: { version: fresh.version, html: fresh.html }, beside })
    }
    const gone = [...run.rooms.values()].filter(version => reads.get(version)?.gone)
    const name = gone.length && !liveGone ? core.text.iri : undefined
    const kind: NoticeKind = started.kind === 'publish' || started.kind === 'delete' || started.kind === 'restore' || started.kind === 'keep' || started.kind === 'refuse' ? started.kind : 'outside'
    const notice = noticeOf(kind, kind === 'refuse' ? undefined : await nameFor(core.text.iri))
    if (liveGone) {
      run.rooms.forEach((version, room) => core.send({ type: 'ended', room, name: core.text.iri }))
      gone.forEach(version => core.retire(version))
      return undefined
    }
    const liveEpoch = core.versions().find(version => version.iri === core.text.iri)?.epoch
    const holding = [...run.rooms].filter(([, version]) => !gone.includes(version) || !core.typed(version)).map(([room]) => room)
    for (const version of gone) {
      epochs[version.room] = liveEpoch ?? 0
      bases[version.room] = Y.encodeSnapshot(version.saved.snapshot)
      core.retire(version, core.text.iri)
    }
    core.send({ type: 'unlock', opId: started.opId, epochs, bases, ...(run.priors && { priors: run.priors }), ...(name && { name }), notice, ...(started.person && { actor: started.person }) })
    core.log?.('unlock', { op: started.opId })
    const item = liveFresh && !liveFresh.gone ? liveFresh.item : undefined
    name && item && core.reportSaved(holding, item)
    return undefined
  }

  async function movedOutside(version: OpVersion, fresh: Extract<Fresh, { version: number }>) {
    const held = version.row
    if (!held || fresh.row?.version !== held.version || held.htmlHash !== core.texts.hash(fresh.html)) {
      return false
    }
    const answer = await core.request({ kind: 'writeRow', iri: version.iri, row: held.iri, ifMatch: `"${held.version}"`, background: true, body: { forVersion: fresh.version } }, version.iri)
    const row = ok(answer) ? readRow(answer.body) : undefined
    row && core.adopt(version, row, { version: fresh.version, html: fresh.html })
    return !!row
  }

  async function changedOutside() {
    const all = core.versions()
    const changed: OpVersion[] = []
    all.forEach(version => core.hold(version, true))
    try {
      for (const version of all) {
        const fresh = core.acting() ? await core.fresh(version) : undefined
        if (fresh && (fresh.gone || fresh.version > version.component.version) && (fresh.gone || !await movedOutside(version, fresh))) {
          changed.push(version)
        }
      }
    }
    finally {
      all.forEach(version => core.hold(version, false))
    }
    return changed
  }

  function besideDraft(versions: OpVersion[]) {
    const [version] = versions
    return version?.live && version.published ? core.versions().find(other => other.iri === version.beside) : undefined
  }

  async function run(started: Started) {
    const versions = started.kind === 'outside' ? await changedOutside() : affected(started)
    const draft = started.kind === 'keep' ? besideDraft(versions) : undefined
    if (draft) {
      started.conn && core.send({ type: 'fail', opId: started.opId, reason: 'moved', movedTo: draft.iri, epoch: draft.epoch })
      return
    }
    if (!versions.length || !core.acting()) {
      failStarter(started, versions.length ? 'stood down' : 'gone')
      settleHandoff(started, false)
      return
    }
    const run: Running = { started, rooms: new Map(versions.map(version => [version.room, version])), acks: new Map(), replies: new Map(), cut: false, done: early.get(started.opId), poke: () => {} }
    early.delete(started.opId)
    running = run
    const live = versions.find(version => version.live)
    const cutRoom = live?.room
    versions.forEach(version => core.hold(version, true))
    let renew = () => {}
    const relock = () => {
      renew = core.clock.after(LOCK_RENEW_MS, () => {
        if (running === run && core.acting()) {
          core.send(lockMessage(run))
          relock()
        }
      })
    }
    try {
      acting()
      core.send(lockMessage(run))
      core.log?.('lock', { op: started.opId, kind: started.kind, rooms: run.rooms.size })
      relock()
      await waitFor(WAIT_MS, () => complete(run))
      acting()
      const folded = await cutAndSave(run)
      run.priors = Object.fromEntries([...run.rooms].map(([room, version]) => [room, Y.encodeSnapshot(version.saved.snapshot)]))
      const cutVersions = new Map([...run.rooms.values()].map(version => [version, version.row?.forVersion ?? version.component.version]))
      const refused = await work(run)
      const failed = await after(run, cutVersions, folded || refused)
      failed && failStarter(started, failed)
    }
    catch (error) {
      if (!(error instanceof Aborted)) {
        throw error
      }
      core.log?.('abort', { op: started.opId, reason: error.message })
      if (core.acting()) {
        unlockSame(run)
        failStarter(started, error.message)
      }
    }
    finally {
      renew()
      running = undefined
      if ((run.drafted || run.moved) && live && live.room === cutRoom && core.acting()) {
        const fresh = run.reads?.get(live)
        core.spend(live, fresh && !fresh.gone ? fresh : undefined, !!run.moved)
      }
      versions.forEach(version => core.hold(version, false))
      settleHandoff(started, run.movedTo !== undefined)
      if (started.kind === 'handoff' || started.kind === 'moved') {
        run.movedTo === undefined ? backoff.set(started.kind, { at: core.clock.now() }) : backoff.delete(started.kind)
      }
    }
  }

  function settleHandoff(started: Started, made: boolean) {
    const waiting = handoffs.get(started.opId)
    handoffs.delete(started.opId)
    waiting?.settle(made)
  }

  function add(started: Started) {
    if (seen.has(started.opId)) {
      return
    }
    seen.add(started.opId)
    if (started.kind === 'handoff') {
      let settle = (_made: boolean) => {}
      const made = new Promise<boolean>(resolve => settle = resolve)
      handoffs.set(started.opId, { made, settle })
    }
    queue.add({ id: started.opId, run: () => {
      started.refused && refusing.delete(started.refused.room)
      return run(started)
    }, fail: (reason) => {
      failStarter(started, reason)
      settleHandoff(started, false)
    } })
  }

  function queueOnce(prefix: string, kind: Kind) {
    const last = backoff.get(kind)
    if (queue.waiting(job => job.id.startsWith(prefix)) || last?.timer) {
      return
    }
    const go = () => {
      last && (last.timer = undefined)
      add({ opId: `${prefix}${core.clock.now()} ${++outsides}`, kind, iri: core.text.iri })
    }
    const wait = (last?.at ?? -Infinity) + RETRY_MS - core.clock.now()
    wait > 0 ? (last!.timer = core.clock.after(wait, go)) : go()
  }

  return {
    start(message: Extract<Op, { type: 'start' }>) {
      add({ opId: message.opId, kind: message.op.kind, op: message.op, server: message.server, conn: message.conn, person: message.person })
    },
    refuse(room: string, clientIds: number[], undo: Uint8Array) {
      const iri = parseRoom(room)?.iri
      if (!iri) {
        return
      }
      const waiting = refusing.get(room)
      if (waiting?.refused) {
        waiting.refused.clientIds = [...new Set([...waiting.refused.clientIds, ...clientIds])]
        waiting.refused.undo = undo.length ? waiting.refused.undo.length ? Y.mergeUpdates([waiting.refused.undo, undo]) : undo : waiting.refused.undo
        return
      }
      const started: Started = { opId: `${refuseOf(iri)}${core.clock.now()} ${++outsides}`, kind: 'refuse', iri, refused: { room, clientIds, undo } }
      refusing.set(room, started)
      add(started)
    },
    outside(iri: string) {
      if (queue.waiting(job => job.id.startsWith(OUTSIDE))) {
        return
      }
      add({ opId: `${OUTSIDE}${core.clock.now()} ${++outsides}`, kind: 'outside', iri })
    },
    handoff() {
      handoffs.size || queueOnce(handoffOf(core.text.iri), 'handoff')
      return [...handoffs.values()][0]?.made ?? Promise.resolve(false)
    },
    moved: () => queueOnce(movedOf(core.text.iri), 'moved'),
    heard(message: Op) {
      const run = running
      if (message.type === 'done' && run?.started.opId !== message.opId && seen.has(message.opId)) {
        early.has(message.opId) || early.set(message.opId, message.ok)
        return
      }
      if (!run || !('opId' in message) || message.opId !== run.started.opId) {
        return
      }
      if (message.type === 'ack') {
        run.acks.set(message.server, new Set([...run.acks.get(message.server) ?? [], ...message.conns]))
      }
      else if (message.type === 'reply' && !run.cut && run.rooms.has(message.room)) {
        run.replies.set(message.conn, { room: message.room, update: message.update })
      }
      else if (message.type === 'done' && message.person === run.started.person && run.done === undefined) {
        run.done = message.ok
      }
      run.poke()
    },
    open: () => queue.open(),
    stop: (reason: string) => queue.stop(reason),
    get running() {
      return running?.started
    },
  }
}

export type Pipeline = ReturnType<typeof createPipeline>
