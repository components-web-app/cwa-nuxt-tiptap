// Owns one shared text for this server while it holds the lease, hearing the relays from before it takes it, those on its own server only directly: loads its one room, putting state into it only through its room entry, saves as someone who typed, runs its operations with each one's lock kept in Redis until it unlocks, answers windows' hellos, reports to them only while its term holds, ends quietly any timed work that runs past its term, says it owns the text again after Redis may have dropped messages once its lease is renewed, stands down at once when it can no longer be sure it owns the text, and when outranked, by a message, a relay's answer or a row a load fences, raises the term counter past the term heard and asks for the text to be taken again at once, giving back a lease it takes again at or below that term.
import { randomUUID } from 'node:crypto'
import * as Y from 'yjs'
import { decodeMessage, encodeMessage } from '../../co-editing/protocol'
import type { Holder, Proxy } from '../saving/proxy'
import { reportFailed, reportSaved, reportSaving } from '../saving/reported-save'
import { createStopping } from '../saving/stopping'
import { createRoomEntry } from '../text/room-entry'
import type { StateBlobs } from '../text/state-blob'
import type { Row } from '../text/state-row'
import { createAutosave } from './autosave'
import { compactOnLoad, markForCompaction } from './compaction'
import type { Bus } from './bus'
import { createClaims } from './unsaved'
import type { Fresh, Html, Label, Op, OpBody, OwnerCore, OwnerTexts, Pipeline, Saved, Saver, SaverDeps, Target, TextRoom, Written } from './core'
import { fenceRow } from './fence'
import { createNobodyHere } from './nobody-here'
import { createHeard } from './messages'
import { loadText, savedOf } from './load'
import { boundOf } from './load-rule'
import { namesOf } from './names'
import type { Text } from './names'
import { createOpsCounter } from './ops-counter'
import { createPeople } from './people'
import { keyedServers, presentGens, rememberedGen } from './present'
import type { Clock, DirectRoom, OpenRoom, Redis } from './ports'
import { createReads } from './reads'
import { createRequests } from './requests'
import { createSaveQueue } from './save-queue'
import { createTerm, Stopped } from './term'
import { twoServers } from './two-servers'

export interface OwnerHooks {
  stoodDown?: (outranked?: number) => void
  retake?: (above: number) => void
  released?: () => void
  report?: (room: string, message: string, conn?: string) => void
  log?: (event: string, fields?: Record<string, unknown>) => void
  warn?: (message: string) => void
}

export interface OwnerDeps {
  text: Text
  server: string
  bus: Bus
  redis: Redis
  clock: Clock
  openRoom: OpenRoom
  proxy: Proxy
  texts: OwnerTexts
  blobs: StateBlobs
  origin: unknown
  lone: boolean
  here: () => Holder[]
  local?: (message: Op) => void
  hooks?: OwnerHooks
  saver: (deps: SaverDeps) => Saver
  pipeline: (core: OwnerCore) => Pipeline
  newLineage?: () => string
  above?: number
}

export function createOwner(deps: OwnerDeps) {
  const { text, server, bus, redis, clock: given, openRoom, proxy, texts, blobs, origin, lone, here, local: toRelay = () => {}, hooks = {}, newLineage = randomUUID } = deps
  const names = namesOf(text)
  const textBlobs = blobs.of(text)
  let room: TextRoom | undefined
  let direct: DirectRoom | undefined
  let stopListening = () => {}
  let unwatch = () => {}
  let stopGaps = () => {}

  const term = createTerm({ redis, clock: given, names, server, lost: () => standDown() })
  const clock: Clock = { now: given.now, after: (ms, run) => given.after(ms, () => term.quiet(run)) }
  const entry = createRoomEntry({ term, origin })
  const people = createPeople({ server, clock, here })
  const claims = createClaims({ server, clock, people, log: hooks.log })
  const closed = (conn: string) => {
    people.closed(conn)
    claims.closed(conn)
  }
  const counter = createOpsCounter({ redis, key: names.ops })
  const others = twoServers({ lone, server, warn: message => hooks.warn?.(message) })
  const dirty = () => !!room && !Y.equalSnapshots(Y.snapshot(room.doc), room.saved.snapshot)
  const autosave = createAutosave({ clock, dirty, save: (holder) => {
    save(undefined, holder, false, true)
  } })
  const windows = (conn?: string) => ({ all: (message: string) => term.act(() => room && hooks.report?.(room.name, message)), own: (message: string) => term.act(() => room && hooks.report?.(room.name, message, conn)) })

  const requests = createRequests({ server, proxy, people, closed, outranked: heard => standDown(heard), term, same: texts.same })
  const { writes } = requests
  const reads = createReads({ field: text.field, live: text.iri, blobs: textBlobs, request: requests.any, write: writes.write })
  const readsAs = (holder: Holder) => createReads({ field: text.field, live: text.iri, blobs: textBlobs, request: build => requests.as(build, holder), write: writes.write })

  function retarget(target: Target, saved?: Saved) {
    if (room) {
      room.target = target
      saved && (room.saved = saved)
    }
  }

  function writeRow(target: Target, y: Uint8Array, html: Html, label?: Label): Promise<Written> {
    if (!room) {
      return Promise.resolve('refused')
    }
    const { gen, lineage } = label ?? room
    return term.answer(reads.writeRow(target, { y, gen, lineage, term: term.term, server, ops: counter.ops(), deletes: counter.kept(), ran: counter.ran() }, texts.hash(html)))
  }

  function restoreRow(target: Target, before: Row): Promise<Written> {
    return room ? term.answer(reads.writeRow(target, before, before.htmlHash)) : Promise.resolve('refused')
  }

  async function apart(): Promise<Label> {
    return { gen: boundOf([await rememberedGen(redis, text), room?.gen ?? -1]), lineage: newLineage() }
  }

  let lastUntil = -Infinity
  function sendOp(body: OpBody) {
    const message = { ...body, term: term.term } as Op
    if (message.type === 'lock') {
      message.until = Math.max(message.until, lastUntil + 1)
      lastUntil = message.until
    }
    term.act(() => {
      message.type === 'lock' && redis.set(names.lock, encodeMessage('op', message), 'PX', message.until - clock.now()).catch(() => null)
      message.type === 'unlock' && redis.set(names.lock, '', 'PX', 1).catch(() => null)
      bus.publish(names.op, encodeMessage('op', message))
      toRelay(message)
    })
  }

  const saver = deps.saver({
    text,
    server,
    texts,
    blobs: textBlobs,
    room: () => room!,
    entry,
    term,
    ops: counter.ops,
    deletes: counter.kept,
    ran: counter.ran,
    request: (build, _iri, holder) => requests.as(build, holder),
    write: writes.write,
    fresh: (iri, holder) => (people.answering(holder) ? readsAs(holder) : reads).fresh(iri),
    writeRow,
    retarget,
    outside: fresh => pipeline.outside(fresh),
    gone: () => pipeline.gone(),
    refuse(holder) {
      closed(holder.conn)
      claims.disown(holder.conn, [])
    },
    higher(row) {
      others.seen(row)
      standDown()
    },
    later: holder => autosave.later(holder),
    credit: change => claims.own(change),
    contributors: (base, now, wait) => claims.contributors(base, now, wait),
    reportSaving: () => reportSaving(windows()),
    reportSaved: item => reportSaved(windows(), item),
    reportFailed: (status, holder) => reportFailed(windows(holder.conn), { status }),
    log: hooks.log,
  })

  const saves = createSaveQueue({ clock, people, claims, saver: () => saver, room: () => room, ops: counter.ops, term, dirty, texts, send: sendOp, log: hooks.log })
  const save = saves.save

  const core: OwnerCore = {
    text,
    server,
    clock,
    texts,
    term,
    ops: counter.ops,
    nextOps: counter.next,
    deletes: counter.deletes,
    deleted: counter.deleted,
    ran: counter.opRan,
    ended: counter.opEnded,
    send: sendOp,
    room: () => room!,
    entry,
    present: () => people.present(),
    keyed: () => keyedServers(redis, names.present),
    hold(on) {
      saves.hold(on)
      autosave.hold(on)
      on || autosave.changed()
    },
    save,
    typist: () => claims.typist(),
    erasedBesides: conn => claims.erasedBesides(conn),
    credit: change => claims.own(change),
    fresh: iri => reads.fresh(iri),
    request: build => requests.any(build),
    writeRow,
    restoreRow,
    apart,
    retarget,
    reportSaved: item => reportSaved(windows(), item),
    standDown: () => standDown(),
    log: (event, fields) => hooks.log?.(event, fields),
  }
  const pipeline = deps.pipeline(core)
  const messages = createHeard({ now: clock.now, room: () => room, term: () => term.term, ops: counter.finished, deletes: counter.deletes, ran: counter.ran, entry, people, claims, pipeline, reads, changed: () => autosave.changed(), save: holder => save(undefined, holder), send: sendOp, outranked: heard => standDown(heard) })

  let higherRow: number | undefined
  async function fence(iri: string, row: Row, gen?: number) {
    const fenced = await fenceRow({ iri, row, term: term.term, server, gen, blobs: textBlobs, write: write => writes.write(write, 'any'), readBack: () => reads.fresh(iri), reread: () => reads.rowOf(iri) })
    if ('higher' in fenced) {
      others.seen(fenced.higher)
      higherRow = fenced.higher.term
    }
    return fenced
  }

  async function compactLoaded(target: Target, history: { y: Uint8Array, gen: number }) {
    return compactOnLoad({
      redis,
      key: names.compact,
      history,
      fenced: target.row,
      seed: () => texts.seed(target.html),
      html: y => savedOf(y, texts).html,
      newLineage,
      write: (y, gen, lineage) => reads.writeRow(target, { y, gen, lineage, term: term.term, server, ops: counter.ops(), deletes: counter.kept(), ran: counter.ran() }, texts.hash(target.html)).then(row => typeof row === 'string' ? undefined : row),
      reread: () => reads.rowOf(target.iri),
    })
  }

  async function take() {
    stopListening = await bus.listen(names.op, (raw) => {
      const message = decodeMessage('op', raw)
      message && !('server' in message && message.server === server) && messages.heard(message)
    })
    const counted = await term.take()
    if (counted === undefined) {
      stopListening()
      messages.close()
      return false
    }
    hooks.log?.('lease', { term: counted, server })
    if (deps.above !== undefined && counted <= deps.above) {
      await release()
      return false
    }
    await counter.counted()
    const loaded = await loadText({ text, server, texts, entry, reads, openRoom, newLineage, ops: counter, gens: { remembered: () => rememberedGen(redis, text), present: () => presentGens(redis, names.present), remember: gen => redis.set(names.gen, String(gen)) }, fence, compact: compactLoaded, raise: term.raise, term }).catch((error: unknown) => {
      if (error instanceof Stopped) {
        return 'stopped' as const
      }
      hooks.log?.('load failed', { room: names.id, error: error instanceof Error ? error.message : String(error) })
      return 'failed' as const
    })
    if (typeof loaded === 'string' || term.state !== 'owning') {
      loaded === 'gone' && term.state === 'owning' && sendOp({ type: 'gone' })
      loaded === 'higher' ? standDown(higherRow) : await release()
      typeof loaded === 'string' || loaded.direct.disconnect().catch(() => {})
      return false
    }
    room = loaded.room
    direct = loaded.direct
    const doc = room.doc
    const changed = () => autosave.changed()
    doc.on('update', changed)
    unwatch = () => doc.off('update', changed)
    hooks.log?.('loaded', { room: room.name, term: term.term, outside: !!loaded.outside })
    sendOp({ type: 'owner', server })
    stopGaps = bus.onGap(() => term.renew().then(() => sendOp({ type: 'owner', server })))
    loaded.compactedFrom && sendOp({ type: 'lineage', room: loaded.compactedFrom, gen: room.gen })
    nobodyHere.start()
    pipeline.open(loaded.outside)
    messages.loaded()
    return true
  }

  const nobodyHere = createNobodyHere({
    clock,
    present: () => people.present().length > 0,
    stillHere: () => people.stillHere(at => redis.get(names.here(at)).then(value => value !== null, () => true)),
    busy: () => pipeline.running || term.state !== 'owning',
    dirty,
    save: () => save(undefined),
    mark: async () => {
      room && await markForCompaction({ redis, key: names.compact, y: room.saved.y })
    },
    release,
    warn: () => hooks.warn?.(`Typing in ${text.iri} (${text.field}) could not be saved for 10 minutes with nobody editing it, and is lost.`),
    log: () => hooks.log?.('unsaved-with-nobody', { room: room?.name }),
  })

  function unload(reason: string) {
    nobodyHere.stop()
    pipeline.stop(reason)
    autosave.stop()
    stopListening()
    stopGaps()
    messages.close()
    unwatch()
    direct?.disconnect().catch(() => {})
    room = undefined
  }

  function standDown(outranked?: number) {
    if (term.state === 'over') {
      return
    }
    const raising = outranked === undefined ? undefined : term.outranked(outranked)
    outranked === undefined && term.standDown()
    hooks.log?.('stand-down', { term: term.term, server, ...(outranked !== undefined && { outranked }) })
    unload('stood down')
    hooks.stoodDown?.(outranked)
    raising?.then(raised => raised && hooks.retake?.(outranked!))
  }

  async function release() {
    if (term.state === 'over') {
      return
    }
    await term.release()
    unload('released')
    hooks.released?.()
  }

  async function flush() {
    const outcome = await save(undefined)
    return outcome === 'saved' || outcome === 'nothing'
  }

  return {
    take,
    heardLocal: (message: Op) => messages.heard(message),
    flush,
    release,
    standDown,
    acting: term.acting,
    room: () => room,
    get term() {
      return term.term
    },
    get state() {
      return term.state
    },
    async shutdown(within: number, warn: (names: string[]) => void) {
      const stopping = createStopping<TextRoom>({ name: held => held.name, unsaved: () => dirty() })
      await stopping.stop(async () => {
        await flush()
        room && stopping.unloading(room)
        await release()
      }, () => room ? [room] : [], within, warn)
    },
  }
}

export type Owner = ReturnType<typeof createOwner>

export type { Fresh }
