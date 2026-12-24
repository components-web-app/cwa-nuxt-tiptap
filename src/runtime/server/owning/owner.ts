// Owns one shared text for this server while it holds the lease: fences each version's row, keeps a direct connection to each room, saves one write at a time as a typist still connected, and stands down at once when it can no longer be sure it owns the text.
import * as Y from 'yjs'
import { decodeMessage, encodeMessage } from '../../co-editing/protocol'
import type { Messages } from '../../co-editing/protocol'
import { parseRoom, roomName } from '../../co-editing/room-name'
import { encodeStateBlob, StateTooLarge } from '../text/state-blob'
import { readRow } from '../text/state-row'
import type { Row } from '../text/state-row'
import type { Answer, OwnerRequest } from '../linking/relay-write'
import { MISDIRECTED } from '../linking/relay-write'
import { classify } from '../saving/classify'
import type { Sent } from '../saving/classify'
import { oneSave, snapshotOf } from '../saving/save'
import type { Projection } from '../saving/save'
import type { Holder, Proxy } from '../saving/proxy'
import { createHolding } from '../saving/holding'
import { invalidReason } from '../saving/api-errors'
import { reportFailed, reportSaved, reportSaving } from '../saving/reported-save'
import type { Windows } from '../saving/reported-save'
import { createStopping } from '../saving/stopping'
import { createLease, RENEW_MS, termAbove } from './lease'
import { fenceRow } from './fence'
import { namesOf } from './names'
import type { Text } from './names'
import type { Bus } from './bus'
import type { Clock, OpenRoom, Redis } from './ports'

export const DEBOUNCE_MS = 500
export const MAX_DEBOUNCE_MS = 2000
export const RETRY_MS = 2000
const RETRIES = 2

type Html = string | null
type Op = Messages['op']

export interface OwnerTexts extends Projection { seed: (html: Html) => Uint8Array }

export interface Version {
  iri: string
  room: string
  epoch: number
  published: boolean
  live: boolean
  doc: Y.Doc
  disconnect: () => Promise<void>
  component: { version: number, html: Html }
  row: Row | undefined
  saved: { y: Uint8Array, snapshot: Y.Snapshot }
  queue: Promise<unknown>
  timer?: () => void
  dirtySince?: number
  failed?: number
}

export type SaveOutcome = 'saved' | 'nothing' | 'unsaved' | 'outside' | 'moved' | 'stopped' | 'failed'

export interface OwnerHooks {
  outside?: (iri: string) => void
  moved?: (iri: string) => void
  stoodDown?: () => void
  released?: () => void
  report?: (room: string, message: string, conn?: string) => void
  failed?: (iri: string, status: number, reason?: string) => void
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
  here: () => Holder[]
  livePublished?: boolean
  hooks?: OwnerHooks
}

const ok = (answer: Answer) => answer.status >= 200 && answer.status < 300
const itemOf = (answer: Answer) => (answer.body ?? {}) as Record<string, any>
const closed = (answer: Answer) => (answer.body as { reason?: string } | undefined)?.reason === 'closed'
const versionOf = (item: Record<string, any>) => Number(item._metadata?.version)

export function createOwner({ text, server, bus, redis, clock, openRoom, proxy, texts, origin, here, livePublished = false, hooks = {} }: OwnerDeps) {
  const names = namesOf(text)
  const versions = new Map<string, Version>()
  const claims = new Map<string, { server: string, conn: string, room: string, at: number }>()
  const remote = new Map<string, Record<string, string>>()
  const sent = new Map<string, Sent>()
  const gone = new Set<string>()
  const unanswered = new Map<string, number>()
  const usable = (conn: string) => !gone.has(conn) && (unanswered.get(conn) ?? 0) < RETRIES
  const unheard = (conn: string) => {
    unanswered.set(conn, (unanswered.get(conn) ?? 0) + 1)
    claims.delete(conn)
  }
  let term = 0
  let state: 'idle' | 'owning' | 'over' = 'idle'
  let stopListening = () => {}
  let stopTick = () => {}
  let held = false

  const lease = createLease({ redis, clock, key: names.lease, termKey: names.term, server, lost: () => standDown() })
  const holding = createHolding<object>({ idle: () => !present(), unload: () => release(), after: clock.after })
  const self = {}

  const publish = (message: Op) => lease.acting() && bus.publish(names.op, encodeMessage('op', message))
  const local = () => here().filter(({ conn }) => !gone.has(conn))
  const remoteHolders = () => [...remote].flatMap(([at, conns]) => Object.keys(conns).map(conn => ({ server: at, conn }))).filter(({ conn }) => usable(conn))
  const present = () => local().length > 0 || remote.size > 0

  function readers(iri?: string) {
    const inRoom = ({ server: at, conn }: Holder) => at === server || !iri || parseRoom(remote.get(at)?.[conn] ?? '')?.iri === iri
    const all = [...local(), ...remoteHolders(), ...[...claims.values()].filter(({ conn }) => usable(conn))]
    const unique = [...new Map(all.map(holder => [`${holder.server} ${holder.conn}`, { server: holder.server, conn: holder.conn }])).values()]
    return [...unique.filter(inRoom), ...unique.filter(holder => !inRoom(holder))]
  }

  async function request(build: OwnerRequest, iri?: string): Promise<Answer> {
    let last: Answer = { status: MISDIRECTED }
    for (const holder of readers(iri)) {
      if (state === 'over' || !lease.acting()) {
        return { status: 0 }
      }
      last = await proxy.send(holder, build, term)
      if (last.status === 0 && holder.server !== server) {
        unheard(holder.conn)
        continue
      }
      if (last.status !== MISDIRECTED) {
        return last
      }
      closed(last) && gone.add(holder.conn)
    }
    return last
  }

  async function readRows(iri: string) {
    const answer = await request({ kind: 'rows', iri, background: true }, iri)
    if (!ok(answer)) {
      return { status: answer.status }
    }
    const member = (itemOf(answer).member ?? []) as unknown[]
    return { status: answer.status, row: readRow(member[0]), stored: member[0] as Record<string, any> | undefined }
  }

  async function readComponent(iri: string, published: boolean) {
    const answer = await request({ kind: 'read', iri, ...(published && { published: true }), background: true }, iri)
    return ok(answer) ? itemOf(answer) : undefined
  }

  async function reread(version: Version) {
    const isLive = version.iri === text.iri
    const [rows, item] = await Promise.all([readRows(version.iri), readComponent(version.iri, isLive)])
    return item && { row: rows.row, version: versionOf(item), html: (item[text.field] ?? null) as Html, draft: isLive && typeof item.draftResource === 'string' }
  }

  async function rowFor(iri: string, item: Record<string, any>, rows: Awaited<ReturnType<typeof readRows>>): Promise<{ row?: Row, made?: true }> {
    if (rows.row || !ok(rows)) {
      return { row: rows.row }
    }
    const html = (item[text.field] ?? null) as Html
    const state = encodeStateBlob({ y: texts.seed(html), epoch: 0, term })
    const body = { state, htmlHash: texts.hash(html), forVersion: versionOf(item) }
    const stored = rows.stored
    const answer = stored
      ? await request({ kind: 'writeRow', iri, row: stored['@id'], ifMatch: `"${stored._metadata?.version}"`, background: true, body }, iri)
      : await request({ kind: 'createRow', iri, background: true, body }, iri)
    const made = ok(answer) ? readRow(answer.body) : undefined
    return made ? { row: made, made: true } : { row: (await readRows(iri)).row }
  }

  async function load(iri: string, item: Record<string, any>, published: boolean, live: boolean, row: Row) {
    const room = roomName({ site: text.site, iri, field: text.field, epoch: row.epoch })
    const direct = await openRoom(room)
    const doc = direct.document!
    await direct.transact(document => Y.applyUpdate(document, row.y, origin))
    const version: Version = { iri, room, epoch: row.epoch, published, live, doc, disconnect: () => direct.disconnect(), component: { version: versionOf(item), html: (item[text.field] ?? null) as Html }, row, saved: { y: row.y, snapshot: snapshotOf(row.y) }, queue: Promise.resolve() }
    versions.set(iri, version)
    doc.on('update', () => changed(version))
    changed(version)
    row.forVersion !== version.component.version && hooks.outside?.(iri)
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
    stopListening = await bus.listen(names.op, heard)
    const live = await readComponent(text.iri, true)
    if (!live) {
      await release()
      return false
    }
    const found = [{ iri: text.iri, item: live, published: livePublished, live: !livePublished }]
    if (typeof live.draftResource === 'string') {
      const draft = await readComponent(live.draftResource, false)
      draft && found.push({ iri: live.draftResource, item: draft, published: false, live: false })
    }
    const rows = await Promise.all(found.map(({ iri }) => readRows(iri)))
    term = termAbove(counted, rows.flatMap(({ row }) => row ? [row.term] : []))
    for (const [at, { iri, item, published, live: toDraft }] of found.entries()) {
      const read = await rowFor(iri, item, rows[at]!)
      if (!read.row) {
        await release()
        return false
      }
      const fenced = read.made ? { row: read.row } : await fenceRow({ iri, row: read.row, term, send: build => request(build, iri), reread: async () => (await readRows(iri)).row })
      if ('higher' in fenced || 'failed' in fenced) {
        'higher' in fenced ? standDown() : await release()
        return false
      }
      if (state !== 'owning') {
        return false
      }
      await load(iri, item, published, toDraft, fenced.row)
    }
    publish({ type: 'owner', term, server })
    tick()
    return state === 'owning'
  }

  function tick() {
    stopTick = clock.after(RENEW_MS, async () => {
      if (state !== 'owning') {
        return
      }
      tick()
      await checkRelease()
    })
  }

  async function stillHere() {
    const keys = await Promise.all([...remote.keys()].map(async at => [at, await redis.get(names.here(at)).catch(() => 'unknown')] as const))
    keys.forEach(([at, value]) => value === null && remote.delete(at))
    return present()
  }

  async function checkRelease() {
    if (await stillHere()) {
      if (held) {
        holding.forget(self)
        held = false
      }
      return
    }
    if ([...versions.values()].every(version => !dirty(version))) {
      await release()
      return
    }
    held || (held = holding.holds(self))
  }

  function dirty(version: Version) {
    return !Y.equalSnapshots(Y.snapshot(version.doc), version.saved.snapshot)
  }

  function changed(version: Version) {
    if (state !== 'owning' || !dirty(version)) {
      return
    }
    const now = clock.now()
    version.dirtySince ??= now
    version.timer?.()
    const wait = Math.max(0, Math.min(DEBOUNCE_MS, version.dirtySince + MAX_DEBOUNCE_MS - now))
    version.timer = clock.after(wait, () => {
      version.timer = undefined
      save(version.iri)
    })
  }

  function typist(version: Version) {
    const typed = [...claims.values()].filter(claim => claim.room === version.room && usable(claim.conn) && (claim.server === server ? local().some(({ conn }) => conn === claim.conn) : remote.has(claim.server)))
    return typed.sort((one, other) => Number(other.server === server) - Number(one.server === server) || other.at - one.at)[0]
  }

  function windowsOf(version: Version, conn?: string): Windows {
    return { all: message => hooks.report?.(version.room, message), own: message => hooks.report?.(version.room, message, conn) }
  }

  function failed(version: Version, status: number, conn?: string, reason?: string) {
    version.failed = status
    reportFailed(windowsOf(version, conn), { status })
    hooks.failed?.(version.iri, status, reason)
  }

  function saved(version: Version, done: Sent, takenAt: number, item: unknown, row: Row | undefined, component?: { version: number, html: Html }) {
    version.saved = { y: done.y, snapshot: Y.decodeSnapshot(done.snapshot) }
    row && (version.row = row)
    component && (version.component = component)
    version.dirtySince = undefined
    version.failed = undefined
    claims.forEach((claim, conn) => claim.room === version.room && claim.at <= takenAt && claims.delete(conn))
    publish({ type: 'saved', term, room: version.room, version: version.row?.version ?? 0, snapshot: done.snapshot })
    reportSaved(windowsOf(version), item)
  }

  function later(version: Version) {
    version.timer?.()
    version.timer = clock.after(RETRY_MS, () => save(version.iri))
  }

  async function attempt(version: Version, leaving?: Holder, tries = 0): Promise<SaveOutcome> {
    if (state !== 'owning') {
      return 'stopped'
    }
    if (!lease.acting()) {
      standDown()
      return 'stopped'
    }
    if (!dirty(version)) {
      return 'nothing'
    }
    const chosen = leaving ?? typist(version)
    const holder = chosen ? { server: chosen.server, conn: chosen.conn } : readers(version.iri)[0]
    if (!holder) {
      return 'unsaved'
    }
    let write
    try {
      write = oneSave(version.doc, { ...version, field: text.field }, term, texts, !chosen)
    }
    catch (error) {
      if (error instanceof StateTooLarge) {
        failed(version, 413, undefined, error.message)
        return 'failed'
      }
      throw error
    }
    sent.set(write.state, write.sent)
    const takenAt = clock.now()
    reportSaving(windowsOf(version))
    const answer = await proxy.send(holder, write.request, term)
    if (state !== 'owning') {
      return 'stopped'
    }
    if (ok(answer)) {
      const item = itemOf(answer)
      const row = write.request.kind === 'write' ? undefined : readRow(item)
      const component = write.request.kind === 'write' ? { version: versionOf(item), html: write.sent.html } : undefined
      const next = row ?? (version.row ? { ...version.row, version: version.row.version + 1, state: write.state, htmlHash: write.sent.htmlHash, term, forVersion: component?.version ?? version.row.forVersion } : (await readRows(version.iri)).row)
      saved(version, write.sent, takenAt, item, next, component)
      return 'saved'
    }
    if (answer.status === 0 && holder.server !== server) {
      unheard(holder.conn)
    }
    if (answer.status === 412 || answer.status === 0) {
      return settle(version, takenAt, tries)
    }
    if (answer.status === MISDIRECTED) {
      closed(answer) && gone.add(holder.conn)
      claims.delete(holder.conn)
      if (leaving || tries >= RETRIES) {
        leaving || later(version)
        return 'unsaved'
      }
      return attempt(version, undefined, tries + 1)
    }
    const refused = [401, 403].includes(answer.status)
    failed(version, answer.status, holder.conn, answer.status === 422 ? invalidReason({ data: answer.body }) : undefined)
    if (refused) {
      claims.delete(holder.conn)
      gone.add(holder.conn)
    }
    if (answer.status >= 500 || refused) {
      later(version)
    }
    return 'failed'
  }

  async function settle(version: Version, takenAt: number, tries: number): Promise<SaveOutcome> {
    const fresh = await reread(version)
    if (state !== 'owning') {
      return 'stopped'
    }
    if (!fresh) {
      later(version)
      return 'failed'
    }
    const found = classify({ term, sent, reread: fresh, held: { version: version.component.version, live: version.live } })
    if ('stop' in found) {
      standDown()
      return 'stopped'
    }
    if ('ours' in found) {
      saved(version, found.ours, takenAt, found.row, found.row, { version: fresh.version, html: found.ours.html })
      changed(version)
      return 'saved'
    }
    if ('moved' in found) {
      hooks.moved?.(version.iri)
      return 'moved'
    }
    if ('outside' in found) {
      hooks.outside?.(version.iri)
      return 'outside'
    }
    fresh.row && (version.row = fresh.row)
    version.component = { version: fresh.version, html: fresh.html }
    if (tries >= RETRIES) {
      later(version)
      return 'failed'
    }
    return attempt(version, undefined, tries + 1)
  }

  function save(iri: string, leaving?: Holder): Promise<SaveOutcome> {
    const version = versions.get(iri)
    if (!version) {
      return Promise.resolve('nothing')
    }
    version.timer?.()
    version.timer = undefined
    const run = version.queue.then(() => attempt(version, leaving))
    version.queue = run.catch(() => {})
    return run
  }

  function versionOfRoom(room: string) {
    const parsed = parseRoom(room)
    return parsed && versions.get(parsed.iri)
  }

  function stale(at: string, room: string) {
    const version = versionOfRoom(room)
    const parsed = parseRoom(room)
    if (version && parsed && parsed.epoch < version.epoch) {
      publish({ type: 'moved', term, server: at, room, epoch: version.epoch })
      return true
    }
    return false
  }

  function heard(raw: string) {
    const message = decodeMessage('op', raw)
    if (!message || state !== 'owning') {
      return
    }
    switch (message.type) {
      case 'typed':
        if (!stale(message.server, message.room)) {
          gone.delete(message.conn)
          claims.set(message.conn, { server: message.server, conn: message.conn, room: message.room, at: clock.now() })
        }
        return
      case 'here':
        message.server !== server && remote.set(message.server, message.conns)
        Object.values(message.conns).forEach(room => stale(message.server, room))
        return
      case 'left': {
        const version = versionOfRoom(message.room)
        if (!version) {
          return
        }
        Y.applyUpdate(version.doc, message.update, origin)
        claims.delete(message.conn)
        save(version.iri, { server: message.server, conn: message.conn }).then(() => gone.add(message.conn))
        return
      }
      case 'refused':
        claims.delete(message.conn)
        gone.add(message.conn)
        return
      case 'owner':
        message.term > term && standDown()
    }
  }

  function unload() {
    stopListening()
    stopTick()
    holding.forget(self)
    versions.forEach((version) => {
      version.timer?.()
      version.disconnect()
    })
    versions.clear()
  }

  function standDown() {
    if (state === 'over') {
      return
    }
    state = 'over'
    lease.standDown()
    unload()
    hooks.stoodDown?.()
  }

  async function release() {
    if (state === 'over') {
      return
    }
    state = 'over'
    await lease.release()
    unload()
    hooks.released?.()
  }

  async function flush() {
    const outcomes = await Promise.all([...versions.keys()].map(iri => save(iri)))
    return outcomes.every(outcome => outcome === 'saved' || outcome === 'nothing')
  }

  return {
    take,
    flush,
    release,
    standDown,
    save,
    request,
    acting: () => state === 'owning' && lease.acting(),
    get term() {
      return term
    },
    get state() {
      return state
    },
    version: (iri: string) => versions.get(iri),
    versions: () => [...versions.values()],
    async writeSeed(iri: string, y: Uint8Array, epoch: number, forVersion: number) {
      const version = versions.get(iri)
      if (!version?.row || !lease.acting()) {
        return { status: 0 }
      }
      return request({ kind: 'writeRow', iri, row: version.row.iri, ifMatch: `"${version.row.version}"`, background: true, body: { state: encodeStateBlob({ y, epoch, term }), htmlHash: version.row.htmlHash, forVersion } }, iri)
    },
    async shutdown(within: number, warn: (names: string[]) => void) {
      const stopping = createStopping<Version>({ name: version => version.room, unsaved: dirty })
      await stopping.stop(async () => {
        await flush()
        await release()
      }, () => [...versions.values()], within, warn)
    },
  }
}

export type Owner = ReturnType<typeof createOwner>
