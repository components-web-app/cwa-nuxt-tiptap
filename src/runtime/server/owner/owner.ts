// Owns one shared text for this server while it holds the lease: loads its one room, saves as someone who typed, runs its operations with each one's lock kept in Redis until it unlocks, answers windows' hellos, puts the owners of its editor IDs back in Redis when asked, and stands down at once when it can no longer be sure it owns the text.
import { randomUUID } from 'node:crypto'
import * as Y from 'yjs'
import { decodeMessage, encodeMessage } from '../../co-editing/protocol'
import type { Holder, Proxy } from '../saving/proxy'
import { reportFailed, reportSaved, reportSaving } from '../saving/reported-save'
import { createStopping } from '../saving/stopping'
import { AUTHORS_MS } from '../access/authors'
import type { StateBlobs } from '../text/state-blob'
import type { Row } from '../text/state-row'
import { createAutosave } from './autosave'
import { compactOnLoad, markForCompaction } from './compaction'
import type { Bus } from './bus'
import type { Fresh, Html, Op, OpBody, OwnerCore, OwnerTexts, Pipeline, Saved, Saver, SaverDeps, Target, TextRoom } from './core'
import { fenceRow } from './fence'
import { createLease } from './lease'
import { createNobodyHere } from './nobody-here'
import { createHeard } from './messages'
import { loadText, savedOf } from './load'
import { namesOf } from './names'
import type { Text } from './names'
import { createOpsCounter } from './ops-counter'
import { createPeople } from './people'
import { keyedServers, presentGens, rememberedGen } from './present'
import type { Clock, DirectRoom, OpenRoom, Redis } from './ports'
import { createReads, ReadFailed } from './reads'
import { clientsOf, newIn, rowAuthors } from './row-authors'
import { createRequests } from './requests'
import { createSaveQueue } from './save-queue'
import { twoServers } from './two-servers'

export interface OwnerHooks {
  stoodDown?: () => void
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
}

export function createOwner(deps: OwnerDeps) {
  const { text, server, bus, redis, clock, openRoom, proxy, texts, blobs, origin, lone, here, local: toRelay = () => {}, hooks = {}, newLineage = randomUUID } = deps
  const names = namesOf(text)
  const textBlobs = blobs.of(text)
  let term = 0
  let state: 'idle' | 'owning' | 'over' = 'idle'
  let room: TextRoom | undefined
  let direct: DirectRoom | undefined
  let stopListening = () => {}
  let unwatch = () => {}

  const lease = createLease({ redis, clock, key: names.lease, termKey: names.term, server, lost: () => standDown() })
  const people = createPeople({ server, clock, here })
  const counter = createOpsCounter({ redis, key: names.ops })
  const ownersAt = rowAuthors({ redis, text, known: new Map() })
  const others = twoServers({ lone, server, warn: message => hooks.warn?.(message) })
  const acting = () => state === 'owning' && lease.acting()
  const dirty = () => !!room && !Y.equalSnapshots(Y.snapshot(room.doc), room.saved.snapshot)
  const autosave = createAutosave({ clock, dirty, save: (holder) => {
    save(undefined, holder)
  } })
  const windows = (conn?: string) => ({ all: (message: string) => room && hooks.report?.(room.name, message), own: (message: string) => room && hooks.report?.(room.name, message, conn) })

  const requests = createRequests({ server, proxy, people, term: () => term, acting })
  const reads = createReads({ field: text.field, live: text.iri, blobs: textBlobs, request: requests.any })
  const readsAs = (holder: Holder) => createReads({ field: text.field, live: text.iri, blobs: textBlobs, request: build => requests.as(build, holder) })

  function retarget(target: Target, saved?: Saved) {
    if (room) {
      room.target = target
      saved && (room.saved = saved)
    }
  }

  async function reserve(update: Uint8Array) {
    const { doc, gen } = room!
    await ownersAt(gen).reserve(newIn(doc, update))
  }

  async function writeRow(target: Target, y: Uint8Array, html: Html): Promise<Row | undefined> {
    if (!room || !acting()) {
      return undefined
    }
    const { gen, lineage } = room
    const authors = await ownersAt(gen).of(y)
    const row = await reads.writeRow(target, { y, gen, lineage, term, server, ops: counter.ops(), authors }, texts.hash(html))
    row && room.target.iri === target.iri && (room.target = { ...room.target, row })
    return row
  }

  function sendOp(body: OpBody) {
    const message = { ...body, term } as Op
    if (acting()) {
      message.type === 'lock' && redis.set(names.lock, encodeMessage('op', message), 'PX', message.until - clock.now()).catch(() => null)
      message.type === 'unlock' && redis.set(names.lock, '', 'PX', 1).catch(() => null)
      bus.publish(names.op, encodeMessage('op', message))
      toRelay(message)
    }
  }

  const saver = deps.saver({
    text,
    server,
    texts,
    blobs: textBlobs,
    origin,
    room: () => room!,
    term: () => term,
    ops: counter.ops,
    authors: y => ownersAt(room!.gen).of(y),
    reserve,
    acting,
    request: (build, _iri, holder) => requests.as(build, holder),
    fresh: (iri, holder) => (people.answering(holder) ? readsAs(holder) : reads).fresh(iri),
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

  const saves = createSaveQueue({ clock, people, saver: () => saver, room: () => room, acting, dirty, texts, send: sendOp, log: hooks.log })
  const save = saves.save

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
    keyed: () => keyedServers(redis, names.present),
    hold(on) {
      saves.hold(on)
      autosave.hold(on)
    },
    save,
    typist: () => people.typist(),
    fresh: iri => reads.fresh(iri),
    request: build => requests.any(build),
    writeRow,
    reserve,
    retarget,
    reportSaved: item => reportSaved(windows(), item),
    log: (event, fields) => hooks.log?.(event, fields),
  }
  const pipeline = deps.pipeline(core)
  const messages = createHeard({ now: clock.now, room: () => room, term: () => term, ops: counter.ops, origin, people, pipeline, reads, changed: () => autosave.changed(), save: holder => save(undefined, holder), send: sendOp, standDown: () => standDown() })

  async function fence(iri: string, row: Row, gen?: number) {
    const fenced = await fenceRow({ iri, row, term, server, gen, blobs: textBlobs, send: build => requests.any(build), reread: () => reads.rowOf(iri) })
    'higher' in fenced && others.seen(fenced.higher)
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
      async write(y, gen, lineage) {
        await ownersAt(gen).reserve([...clientsOf(y).keys()])
        return reads.writeRow(target, { y, gen, lineage, term, server, ops: counter.ops(), authors: await ownersAt(gen).of(y) }, texts.hash(target.html))
      },
      reread: () => reads.rowOf(target.iri),
    })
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
    hooks.log?.('lease', { term, server })
    await counter.counted()
    stopListening = await bus.listen(names.op, (raw) => {
      const message = decodeMessage('op', raw)
      message && state === 'owning' && messages.heard(message)
    })
    const loaded = await loadText({ text, server, texts, origin, reads, openRoom, newLineage, ops: counter, owners: ownersAt, gens: { remembered: () => rememberedGen(redis, text), present: () => presentGens(redis, names.present), remember: gen => redis.set(names.gen, String(gen), 'PX', AUTHORS_MS) }, fence, compact: compactLoaded, termed: (next) => {
      term = next
    }, still: () => state === 'owning' }, counted).catch((error) => {
      if (error instanceof ReadFailed) {
        return 'failed' as const
      }
      throw error
    })
    if (typeof loaded === 'string' || state !== 'owning') {
      loaded === 'gone' && state === 'owning' && sendOp({ type: 'gone' })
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
    loaded.compactedFrom && sendOp({ type: 'lineage', room: loaded.compactedFrom, gen: room.gen })
    nobodyHere.start()
    pipeline.open(loaded.outside)
    messages.loaded(room)
    return true
  }

  const nobodyHere = createNobodyHere({
    clock,
    present: () => people.present().length > 0,
    stillHere: () => people.stillHere(at => redis.get(names.here(at)).then(value => value !== null, () => true)),
    busy: () => pipeline.running || state !== 'owning',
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
    heardLocal: (message: Op) => state === 'owning' && messages.heard(message),
    reseed: async () => {
      room && await ownersAt(room.gen).again()
    },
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
