// Owns one shared text for this server while it holds the lease: loads its one room, saves as someone who typed, runs its operations, answers windows' hellos, and stands down at once when it can no longer be sure it owns the text.
import { randomUUID } from 'node:crypto'
import * as Y from 'yjs'
import { decodeMessage, encodeMessage } from '../../co-editing/protocol'
import type { Holder, Proxy } from '../saving/proxy'
import { reportFailed, reportSaved, reportSaving } from '../saving/reported-save'
import { createStopping } from '../saving/stopping'
import type { Row } from '../text/state-row'
import { createAutosave } from './autosave'
import { compact, COMPACTING_MS } from './compaction'
import type { Bus } from './bus'
import type { Fresh, Html, Op, OpBody, OwnerCore, OwnerTexts, Pipeline, SaveInput, SaveOutcome, Saved, Saver, SaverDeps, Target, TextRoom } from './core'
import { fenceRow } from './fence'
import { createLease, RENEW_MS } from './lease'
import { loadText } from './load'
import { namesOf } from './names'
import type { Text } from './names'
import { createOpsCounter } from './ops-counter'
import { createPeople } from './people'
import type { Clock, DirectRoom, OpenRoom, Redis } from './ports'
import { createReads, ReadFailed } from './reads'
import { createRequests } from './requests'
import { twoServers } from './two-servers'

export interface OwnerHooks {
  stoodDown?: () => void
  released?: () => void
  report?: (room: string, message: string, conn?: string) => void
  log?: (event: string, fields?: Record<string, unknown>) => void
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
  origin: unknown
  lone: boolean
  here: () => Holder[]
  local?: (message: Op) => void
  hooks?: OwnerHooks
  saver: (deps: SaverDeps) => Saver
  pipeline: (core: OwnerCore) => Pipeline
  newLineage?: () => string
}

const SAVE_TRIES = 2
const COMPACTING_WAIT_MS = 200

export function createOwner(deps: OwnerDeps) {
  const { text, server, bus, redis, clock, openRoom, proxy, texts, origin, lone, here, local: toRelay = () => {}, hooks = {}, newLineage = randomUUID } = deps
  const names = namesOf(text)
  let term = 0
  let state: 'idle' | 'owning' | 'over' = 'idle'
  let room: TextRoom | undefined
  let direct: DirectRoom | undefined
  let queue: Promise<unknown> = Promise.resolve()
  let held = false
  let leaver: Holder | undefined
  let asks: Extract<Op, { type: 'ask' }>[] = []
  let stopListening = () => {}
  let stopTick = () => {}
  let unwatch = () => {}

  const lease = createLease({ redis, clock, key: names.lease, termKey: names.term, server, lost: () => standDown() })
  const people = createPeople({ server, clock, here })
  const counter = createOpsCounter({ redis, key: names.ops })
  const others = twoServers({ lone, server, warn: message => hooks.log?.('two-servers', { message }) })
  const acting = () => state === 'owning' && lease.acting()
  const dirty = () => !!room && !Y.equalSnapshots(Y.snapshot(room.doc), room.saved.snapshot)
  const autosave = createAutosave({ clock, dirty, save: (holder) => {
    save(undefined, holder)
  } })
  const windows = (conn?: string) => ({ all: (message: string) => room && hooks.report?.(room.name, message), own: (message: string) => room && hooks.report?.(room.name, message, conn) })

  const requests = createRequests({ server, proxy, people, term: () => term, acting })
  const reads = createReads({ field: text.field, live: text.iri, request: requests.any })
  const readsAs = (holder: Holder) => createReads({ field: text.field, live: text.iri, request: build => requests.as(build, holder) })

  function retarget(target: Target, saved?: Saved) {
    if (room) {
      room.target = target
      saved && (room.saved = saved)
    }
  }

  async function writeRow(target: Target, y: Uint8Array, html: Html): Promise<Row | undefined> {
    if (!room || !acting()) {
      return undefined
    }
    const row = await reads.writeRow(target, { y, gen: room.gen, lineage: room.lineage, term, server, ops: counter.ops() }, texts.hash(html))
    row && room.target.iri === target.iri && (room.target = { ...room.target, row })
    return row
  }

  function sendOp(body: OpBody) {
    const message = { ...body, term } as Op
    if (acting()) {
      bus.publish(names.op, encodeMessage('op', message))
      toRelay(message)
    }
  }

  const saver = deps.saver({
    text,
    server,
    texts,
    origin,
    room: () => room!,
    term: () => term,
    ops: counter.ops,
    acting,
    request: (build, _iri, holder) => requests.as(build, holder),
    fresh: (iri, holder) => readsAs(holder).fresh(iri),
    retarget,
    outside: fresh => pipeline.outside(fresh),
    gone: () => pipeline.gone(),
    refuse: holder => people.closed(holder.conn),
    higher(row) {
      others.seen(row)
      standDown()
    },
    later: holder => autosave.later(holder),
    reportSaving: () => reportSaving(windows()),
    reportSaved: item => reportSaved(windows(), item),
    reportFailed: (status, holder) => reportFailed(windows(holder.conn), { status }),
    log: hooks.log,
  })

  function save(input: SaveInput | undefined, holder?: Holder, alone = false): Promise<SaveOutcome> {
    if (!input && held) {
      holder && (leaver = holder)
      return Promise.resolve('unsaved')
    }
    const run = queue.then(async (): Promise<SaveOutcome> => {
      if (!room || !acting()) {
        return 'stopped'
      }
      if (!input && !dirty()) {
        return 'nothing'
      }
      const given = holder ?? leaver
      leaver = undefined
      const taken = input ?? { y: Y.encodeStateAsUpdate(room.doc), snapshot: Y.encodeSnapshot(Y.snapshot(room.doc)), html: texts.toHtml(room.doc) }
      const takenAt = clock.now()
      const passed = new Set<string>()
      for (let tries = 0; tries < SAVE_TRIES; tries++) {
        const chosen = given ?? people.typist()
        const by = chosen ?? people.readers().find(({ conn }) => !passed.has(conn))
        if (!by) {
          return 'unsaved'
        }
        const outcome = await saver.save(taken, by, { alone, background: !chosen })
        if (outcome === 'saved' && room) {
          people.saved(takenAt)
          sendOp({ type: 'saved', room: room.name, version: room.target.row?.version ?? 0, snapshot: taken.snapshot })
          hooks.log?.('saved', { room: room.name, version: room.target.version })
        }
        if (outcome !== 'unsaved' || given) {
          return outcome
        }
        passed.add(by.conn)
        chosen && people.left(by.conn)
      }
      return 'unsaved'
    })
    queue = run.catch(() => {})
    return run
  }

  const core: OwnerCore = {
    text,
    server,
    clock,
    origin,
    texts,
    acting,
    term: () => term,
    ops: counter.ops,
    nextOps: counter.next,
    send: sendOp,
    room: () => room!,
    present: () => people.present(),
    hold(on) {
      held = on
      autosave.hold(on)
    },
    save,
    typist: () => people.typist(),
    fresh: iri => reads.fresh(iri),
    request: build => requests.any(build),
    writeRow,
    retarget,
    reportSaved: item => reportSaved(windows(), item),
  }
  const pipeline = deps.pipeline(core)

  async function fence(iri: string, row: Row, gen?: number) {
    const fenced = await fenceRow({ iri, row, term, server, gen, send: build => requests.any(build), reread: () => reads.rowOf(iri) })
    'higher' in fenced && others.seen(fenced.higher)
    return fenced
  }

  async function take() {
    if (state !== 'idle') {
      return false
    }
    const counted = await lease.take()
    if (counted === undefined) {
      return false
    }
    state = 'owning'
    term = counted
    await compacted()
    stopListening = await bus.listen(names.op, (raw) => {
      const message = decodeMessage('op', raw)
      message && heard(message)
    })
    const loaded = await loadText({ text, server, texts, origin, reads, openRoom, newLineage, ops: counter, fence, termed: (next) => {
      term = next
    }, still: () => state === 'owning' }, counted).catch((error) => {
      if (error instanceof ReadFailed) {
        return 'failed' as const
      }
      throw error
    })
    if (typeof loaded === 'string' || state !== 'owning') {
      loaded === 'higher' ? standDown() : await release()
      typeof loaded === 'string' || loaded.direct.disconnect().catch(() => {})
      return false
    }
    room = loaded.room
    direct = loaded.direct
    const doc = room.doc
    const changed = () => autosave.changed()
    doc.on('update', changed)
    unwatch = () => doc.off('update', changed)
    hooks.log?.('loaded', { room: room.name, term, outside: !!loaded.outside })
    sendOp({ type: 'owner', server })
    tick()
    pipeline.open()
    loaded.outside && pipeline.outside(loaded.outside)
    asks.forEach(answer)
    asks = []
    return true
  }

  async function compacted() {
    const until = clock.now() + COMPACTING_MS
    while (state === 'owning' && clock.now() < until && await redis.get(names.compacting).catch(() => null) !== null) {
      await new Promise(resolve => clock.after(COMPACTING_WAIT_MS, () => resolve(undefined)))
    }
  }

  function tick() {
    stopTick = clock.after(RENEW_MS, async () => {
      if (state !== 'owning') {
        return
      }
      tick()
      await people.stillHere(at => redis.get(names.here(at)).then(value => value !== null, () => true))
      if (people.present().length || pipeline.running || state !== 'owning') {
        return
      }
      const outcome = dirty() ? await save(undefined) : 'nothing'
      if (outcome !== 'nothing' && outcome !== 'saved') {
        return hooks.log?.('unsaved-with-nobody', { room: room?.name })
      }
      room && await compact({ redis, key: names.compacting, server, room, texts, newLineage, write: async (y, gen, lineage) => !!room && !!await reads.writeRow(room.target, { y, gen, lineage, term, server, ops: counter.ops() }, texts.hash(room.saved.html)) })
      await release()
    })
  }

  function answer(ask: Extract<Op, { type: 'ask' }>) {
    if (!room) {
      return
    }
    ask.room === room.name
      ? sendOp({ type: 'hello', id: ask.id, gen: room.gen, ops: counter.ops(), base: Y.encodeSnapshot(room.saved.snapshot), ...(pipeline.notice && { notice: pipeline.notice }) })
      : sendOp({ type: 'lineage', room: ask.room, gen: room.gen })
  }

  function heard(message: Op) {
    if (state !== 'owning') {
      return
    }
    switch (message.type) {
      case 'start':
        return pipeline.start(message)
      case 'ack':
      case 'done':
        return pipeline.heard(message)
      case 'ask':
        return room ? answer(message) : asks.push(message)
      case 'typed':
        if (room && message.room !== room.name) {
          return sendOp({ type: 'lineage', room: message.room, gen: room.gen })
        }
        people.typed(message)
        return autosave.changed()
      case 'here':
        people.here(message.server, message.conns)
        room && new Set(Object.values(message.conns)).forEach(shown => shown !== room!.name && sendOp({ type: 'lineage', room: shown, gen: room!.gen }))
        return Object.keys(message.conns).length && autosave.changed()
      case 'left':
        if (!room || message.room !== room.name) {
          return
        }
        Y.applyUpdate(room.doc, message.update, origin)
        people.left(message.conn)
        save(undefined, { server: message.server, conn: message.conn }).finally(() => people.closed(message.conn))
        return
      case 'refused':
        people.closed(message.conn)
        return pipeline.refuse(message.conn, message.clientIds, message.undo)
      case 'refresh':
        return room && reads.fresh(room.target.iri).then((fresh) => {
          !fresh.gone && room && fresh.html !== room.saved.html && pipeline.outside(fresh)
        }, () => {})
      case 'owner':
        message.term > term && standDown()
    }
  }

  function unload(reason: string) {
    pipeline.stop(reason)
    autosave.stop()
    stopListening()
    stopTick()
    unwatch()
    direct?.disconnect().catch(() => {})
    room = undefined
  }

  function standDown() {
    if (state === 'over') {
      return
    }
    state = 'over'
    hooks.log?.('stand-down', { term, server })
    lease.standDown()
    unload('stood down')
    hooks.stoodDown?.()
  }

  async function release() {
    if (state === 'over') {
      return
    }
    state = 'over'
    await lease.release()
    unload('released')
    hooks.released?.()
  }

  async function flush() {
    const outcome = await save(undefined)
    return outcome === 'saved' || outcome === 'nothing'
  }

  return {
    take,
    heardLocal: heard,
    flush,
    release,
    standDown,
    acting,
    room: () => room,
    get term() {
      return term
    },
    get state() {
      return state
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
