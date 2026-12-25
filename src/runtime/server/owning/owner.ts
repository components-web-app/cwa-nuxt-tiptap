// Owns one shared text for this server while it holds the lease: fences each version's row, keeps a direct connection to each version's room, saves one write at a time as a typist still connected, hands the live version's first edit to a draft, runs the text's operations, and stands down at once when it can no longer be sure it owns the text.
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
import { createPipeline } from '../operations/pipeline'
import type { CutOutcome, Fresh, OpBody } from '../operations/pipeline'

export const DEBOUNCE_MS = 500
export const MAX_DEBOUNCE_MS = 2000
export const RETRY_MS = 2000
const MAX_INVALID_WAIT_MS = 60_000
export const SPENT_MS = 20_000
const RETRIES = 2
const UNHEARD_RETRY_MS = 30_000

type Html = string | null
type Op = Messages['op']

export interface OwnerTexts extends Projection { seed: (html: Html) => Uint8Array, replace: (doc: Y.Doc, html: Html) => void }

export interface Version {
  iri: string
  room: string
  epoch: number
  published: boolean
  publishable: boolean
  beside?: string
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
  stranded?: boolean
  invalid?: { wait: number, until: number }
  held?: boolean
  leaver?: Holder
  drafted?: { iri: string, y: Uint8Array }
  spent?: { html: Html, stop: () => void, waiting: Set<string>, opId?: string, told?: Set<string> }
  unwatch?: () => void
}

export type SaveOutcome = 'saved' | 'nothing' | 'unsaved' | 'outside' | 'moved' | 'stopped' | 'failed' | 'drafts' | 'drafted'

export interface OwnerHooks {
  outside?: (iri: string) => void
  moved?: (iri: string) => void
  stoodDown?: () => void
  released?: () => void
  report?: (room: string, message: string, conn?: string) => void
  failed?: (iri: string, status: number, reason?: string) => void
  log?: (event: string, fields?: Record<string, string | number | boolean | undefined>) => void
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
  here: () => (Holder & { shows?: string })[]
  hooks?: OwnerHooks
  local?: (message: Op) => void
}

const ok = (answer: Answer) => answer.status >= 200 && answer.status < 300
const itemOf = (answer: Answer) => (answer.body ?? {}) as Record<string, any>
const closed = (answer: Answer) => (answer.body as { reason?: string } | undefined)?.reason === 'closed'
const versionOf = (item: Record<string, any>) => Number(item._metadata?.version)
const draftOf = (item: Record<string, any>) => typeof item.draftResource === 'string' ? item.draftResource as string : undefined

export function createOwner({ text, server, bus, redis, clock, openRoom, proxy, texts, origin, here, hooks = {}, local: toRelay = () => {} }: OwnerDeps) {
  const names = namesOf(text)
  const versions = new Map<string, Version>()
  const claims = new Map<string, { server: string, conn: string, room: string, at: number }>()
  const remote = new Map<string, Record<string, string>>()
  const sent = new Map<string, Sent>()
  const gone = new Set<string>()
  const unanswered = new Map<string, { count: number, server: string, at: number }>()
  let unread = false
  const usable = (conn: string) => {
    const missed = unanswered.get(conn)
    return !gone.has(conn) && (!missed || missed.count < RETRIES || clock.now() - missed.at >= UNHEARD_RETRY_MS)
  }
  const unheard = ({ server: at, conn }: Holder) => {
    unanswered.set(conn, { count: (unanswered.get(conn)?.count ?? 0) + 1, server: at, at: clock.now() })
    claims.delete(conn)
  }
  const heardFrom = (at: string) => unanswered.forEach((missed, conn) => missed.server === at && unanswered.delete(conn))
  let term = 0
  let state: 'idle' | 'owning' | 'over' = 'idle'
  let stopListening = () => {}
  let stopTick = () => {}
  let held = false
  let ready = false

  const lease = createLease({ redis, clock, key: names.lease, termKey: names.term, server, lost: () => standDown() })
  const holding = createHolding<object>({ idle: () => !present(), unload: () => release(), after: clock.after })
  const self = {}
  const pipeline = createPipeline({
    text,
    server,
    clock,
    texts,
    origin,
    acting: () => state === 'owning' && lease.acting(),
    term: () => term,
    send: body => sendOp(body),
    versions: () => [...versions.values()],
    present: () => [...(local().length ? [server] : []), ...[...remote].filter(([at, conns]) => at !== server && Object.keys(conns).length).map(([at]) => at)],
    hold(opVersion, on) {
      const version = versions.get(opVersion.iri)
      if (!version) {
        return
      }
      version.held = on
      on || changed(version)
    },
    async save(opVersion, source, holder) {
      const version = versions.get(opVersion.iri)
      if (!version) {
        return 'stopped' as CutOutcome
      }
      const by = holder ?? (typist(version) ? undefined : version.leaver)
      version.leaver = undefined
      return save(version.iri, by, source)
    },
    async draft(opVersion, source, holder) {
      const version = versions.get(opVersion.iri)
      if (!version) {
        return { outcome: 'stopped' as CutOutcome }
      }
      const by = holder ?? (typist(version) ? undefined : version.leaver)
      version.leaver = undefined
      version.drafted = undefined
      if (texts.toHtml(source) === version.component.html) {
        return { outcome: await save(version.iri, by, source) }
      }
      const outcome = await version.queue.then(() => attempt(version, by, 0, source, version.epoch, true))
      return { outcome, made: version.drafted }
    },
    adoptDraft,
    reportSaved: (rooms, item) => rooms.forEach(room => reportSaved({ all: message => hooks.report?.(room, message), own: () => {} }, item)),
    typed(opVersion) {
      const version = versions.get(opVersion.iri)
      return !!version && (!!typist(version) || !!version.leaver)
    },
    fresh,
    request: (build, iri) => request(build, iri),
    advance: (opVersion, next) => advance(versions.get(opVersion.iri)!, next),
    retire(opVersion, to) {
      const version = versions.get(opVersion.iri)
      if (!version) {
        return
      }
      version.timer?.()
      version.unwatch?.()
      versions.delete(version.iri)
      claims.forEach((claim, conn) => claim.room === version.room && claims.delete(conn))
      to && forwarded.set(version.iri, to)
      besides()
      version.disconnect()
    },
    outside: iri => outside(iri),
    spend(opVersion, fresh, moved) {
      const version = versions.get(opVersion.iri)
      if (!version) {
        return
      }
      version.timer?.()
      version.spent?.stop()
      Object.assign(version, { timer: undefined, dirtySince: undefined, leaver: undefined })
      fresh && Object.assign(version, { component: { version: fresh.version, html: fresh.html }, row: fresh.row ?? version.row })
      claims.forEach((claim, conn) => claim.room === version.room && claims.delete(conn))
      const waiting = moved ? windowsIn(version.room) : new Set<string>()
      const opId = waiting.size ? `spent ${version.room} ${clock.now()}` : undefined
      version.spent = { html: fresh ? fresh.html : storedHtml(version.saved.y), stop: opId ? clock.after(SPENT_MS, () => unspend(version)) : () => {}, waiting, opId }
      if (!opId) {
        unspend(version)
        return
      }
      lockSpent(version)
    },
    unspend: opVersion => versions.get(opVersion.iri) && unspend(versions.get(opVersion.iri)!),
    adopt(opVersion, row, component) {
      const version = versions.get(opVersion.iri)
      version && Object.assign(version, { row, component })
    },
    log: hooks.log,
  })

  const publish = (message: Op) => lease.acting() && bus.publish(names.op, encodeMessage('op', message))
  const forwarded = new Map<string, string>()
  const checking = new Set<string>()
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
        unheard(holder)
        continue
      }
      if (last.status !== MISDIRECTED) {
        return last
      }
      closed(last) && gone.add(holder.conn)
    }
    unread ||= (build.kind === 'read' || build.kind === 'rows') && last.status === MISDIRECTED && (!last.body || closed(last))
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

  async function fresh(version: Pick<Version, 'iri'>): Promise<Fresh | undefined> {
    const isLive = version.iri === text.iri
    const [rows, answer] = await Promise.all([readRows(version.iri), request({ kind: 'read', iri: version.iri, ...(isLive && { published: true }), background: true }, version.iri)])
    if (answer.status === 404) {
      return { gone: true }
    }
    if (!ok(answer) || !ok(rows)) {
      return undefined
    }
    const item = itemOf(answer)
    return { row: rows.row, version: versionOf(item), html: (item[text.field] ?? null) as Html, item, ...(isLive && draftOf(item) && { draft: draftOf(item) }) }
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

  async function load(iri: string, item: Record<string, any>, row: Row) {
    const room = roomName({ site: text.site, iri, field: text.field, epoch: row.epoch })
    const direct = await openRoom(room)
    const doc = direct.document!
    await direct.transact(document => Y.applyUpdate(document, row.y, origin))
    const live = iri === text.iri
    const behind = row.forVersion !== versionOf(item)
    const component = behind ? { version: row.forVersion ?? 0, html: storedHtml(row.y) } : { version: versionOf(item), html: (item[text.field] ?? null) as Html }
    const version: Version = { iri, room, epoch: row.epoch, published: false, publishable: live && item._metadata?.publishable !== undefined, ...(live && row.beside && { beside: row.beside }), live, doc, disconnect: () => direct.disconnect(), component, row, saved: { y: row.y, snapshot: snapshotOf(row.y) }, queue: Promise.resolve() }
    versions.set(iri, version)
    besides()
    watch(version)
    changed(version)
    behind && outside(iri)
  }

  function storedHtml(y: Uint8Array) {
    const doc = new Y.Doc({ gc: false })
    Y.applyUpdate(doc, y)
    const html = texts.toHtml(doc)
    doc.destroy()
    return html
  }

  function besides() {
    const live = versions.get(text.iri)
    live && (live.published = !!live.beside && versions.has(live.beside))
  }

  async function adoptDraft(iri: string) {
    const known = versions.get(iri)
    if (known || state !== 'owning') {
      return known
    }
    const item = await readComponent(iri, false)
    const read = item && await rowFor(iri, item, await readRows(iri))
    if (!item || !read?.row || state !== 'owning') {
      return undefined
    }
    if (read.row.term > term) {
      standDown()
      return undefined
    }
    const fenced = read.made || read.row.term === term ? { row: read.row } : await fenceRow({ iri, row: read.row, term, send: build => request(build, iri), reread: async () => (await readRows(iri)).row })
    if ('higher' in fenced) {
      standDown()
    }
    if (!('row' in fenced) || state !== 'owning' || versions.has(iri)) {
      return versions.get(iri)
    }
    await load(iri, item, fenced.row)
    return versions.get(iri)
  }

  function watch(version: Version) {
    const doc = version.doc
    const onUpdate = () => changed(version)
    doc.on('update', onUpdate)
    version.unwatch = () => doc.off('update', onUpdate)
  }

  async function advance(version: Version, next: { epoch: number, y: Uint8Array, row: Row, component: { version: number, html: Html }, beside?: string }) {
    const old = { room: version.room, disconnect: version.disconnect }
    const room = roomName({ site: text.site, iri: version.iri, field: text.field, epoch: next.epoch })
    const direct = await openRoom(room)
    const doc = direct.document!
    await direct.transact(document => Y.applyUpdate(document, next.y, origin))
    version.timer?.()
    version.unwatch?.()
    Object.assign(version, { room, epoch: next.epoch, doc, disconnect: () => direct.disconnect(), component: next.component, row: next.row, saved: { y: next.y, snapshot: snapshotOf(next.y) }, timer: undefined, dirtySince: undefined, failed: undefined, leaver: undefined, beside: version.live ? next.beside : undefined })
    besides()
    watch(version)
    claims.forEach((claim, conn) => claim.room === old.room && claims.delete(conn))
    old.disconnect().catch(() => {})
  }

  function outside(iri: string) {
    unread = false
    hooks.outside?.(iri)
    pipeline.outside(iri)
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
    const found = [{ iri: text.iri, item: live }]
    const drafted = draftOf(live)
    if (drafted) {
      const draft = await readComponent(drafted, false)
      draft && found.push({ iri: drafted, item: draft })
    }
    const rows = await Promise.all(found.map(({ iri }) => readRows(iri)))
    term = termAbove(counted, rows.flatMap(({ row }) => row ? [row.term] : []))
    hooks.log?.('lease', { term, server })
    for (const [at, { iri, item }] of found.entries()) {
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
      hooks.log?.('fence', { term, epoch: fenced.row.epoch })
      const current = await readComponent(iri, iri === text.iri)
      if (!current || state !== 'owning') {
        state === 'owning' && await release()
        return false
      }
      await load(iri, current, fenced.row)
    }
    publish({ type: 'owner', term, server })
    tick()
    ready = true
    pipeline.open()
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
    settleSpent()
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

  function unspend(version: Version) {
    const spent = version.spent
    if (!spent) {
      return
    }
    spent.stop()
    version.spent = undefined
    texts.toHtml(version.doc) === spent.html || version.doc.transact(() => texts.replace(version.doc, spent.html), origin)
    const y = Y.encodeStateAsUpdate(version.doc)
    version.saved = { y, snapshot: snapshotOf(y) }
    spent.opId && sendOp({ type: 'unlock', opId: spent.opId, epochs: { [version.room]: version.epoch }, bases: { [version.room]: Y.encodeSnapshot(version.saved.snapshot) } })
  }

  function lockSpent(version: Version) {
    const spent = version.spent!
    sendOp({ type: 'lock', opId: spent.opId!, rooms: { [version.room]: Y.encodeStateVector(version.doc) }, until: clock.now() + SPENT_MS, free: [...spent.waiting].map(key => key.split(' ')[1]!) })
  }

  function settleSpent() {
    versions.forEach((version) => {
      const spent = version.spent
      if (!spent) {
        return
      }
      const still = windowsIn(version.room)
      if (![...spent.waiting].some(key => still.has(key))) {
        return unspend(version)
      }
      ;[...still].some(key => !spent.waiting.has(key) && !spent.told?.has(key)) && lockSpent(version)
      spent.told = still
    })
  }

  function windowsIn(room: string) {
    const here = local().filter(holder => holder.shows === room).map(({ conn }) => `${server} ${conn}`)
    const there = [...remote].flatMap(([at, conns]) => Object.entries(conns).filter(([, shown]) => shown === room).map(([conn]) => `${at} ${conn}`))
    return new Set([...here, ...there])
  }

  function sendOp(body: OpBody) {
    const message = { ...body, term } as Op
    if (publish(message)) {
      toRelay(message)
    }
  }

  function dirty(version: Version) {
    return !Y.equalSnapshots(Y.snapshot(version.doc), version.saved.snapshot)
  }

  function changed(version: Version) {
    if (state !== 'owning' || version.held || version.spent || !dirty(version)) {
      return
    }
    const now = clock.now()
    version.dirtySince ??= now
    version.timer?.()
    const wait = Math.max(0, Math.min(DEBOUNCE_MS, version.dirtySince + MAX_DEBOUNCE_MS - now), (version.invalid?.until ?? 0) - now)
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
    version.invalid = undefined
    claims.forEach((claim, conn) => claim.room === version.room && claim.at <= takenAt && claims.delete(conn))
    publish({ type: 'saved', term, room: version.room, version: version.row?.version ?? 0, snapshot: done.snapshot })
    hooks.log?.('saved', { document: version.room, version: version.component.version })
    reportSaved(windowsOf(version), item)
  }

  function later(version: Version) {
    version.timer?.()
    version.timer = clock.after(RETRY_MS, () => save(version.iri))
  }

  async function attempt(version: Version, leaving?: Holder, tries = 0, source = version.doc, epoch = version.epoch, drafting = false): Promise<SaveOutcome> {
    if (state !== 'owning') {
      return 'stopped'
    }
    if (version.epoch !== epoch) {
      return 'moved'
    }
    if (!lease.acting()) {
      standDown()
      return 'stopped'
    }
    if (Y.equalSnapshots(Y.snapshot(source), version.saved.snapshot)) {
      return 'nothing'
    }
    const chosen = leaving ?? typist(version)
    const holder = chosen ? { server: chosen.server, conn: chosen.conn } : readers(version.iri)[0]
    version.stranded = !holder
    if (!holder) {
      return 'unsaved'
    }
    let write
    try {
      write = oneSave(source, drafting ? { ...version, field: text.field, epoch: 0, row: undefined, published: false, beside: undefined } : { ...version, field: text.field }, term, texts, !chosen)
    }
    catch (error) {
      if (error instanceof StateTooLarge) {
        failed(version, 413, undefined, error.message)
        return 'failed'
      }
      throw error
    }
    if (!drafting && write.request.kind === 'write' && makesDraft(version)) {
      return 'drafts'
    }
    sent.set(write.state, write.sent)
    const takenAt = clock.now()
    reportSaving(windowsOf(version))
    const answer = await proxy.send(holder, write.request, term)
    answer.status === 0 || heardFrom(holder.server)
    if (state !== 'owning') {
      return 'stopped'
    }
    if (ok(answer)) {
      const item = itemOf(answer)
      if (drafting && typeof item['@id'] === 'string' && item['@id'] !== version.iri) {
        version.drafted = { iri: item['@id'], y: write.sent.y }
        reportSaved(windowsOf(version), item)
        return 'drafted'
      }
      const row = write.request.kind === 'write' ? undefined : readRow(item)
      const component = write.request.kind === 'write' ? { version: versionOf(item), html: write.sent.html } : undefined
      const next = row ?? (version.row ? { ...version.row, version: version.row.version + 1, state: write.state, htmlHash: write.sent.htmlHash, term, forVersion: component?.version ?? version.row.forVersion } : (await readRows(version.iri)).row)
      saved(version, write.sent, takenAt, item, next, component)
      return 'saved'
    }
    if (answer.status === 0 && holder.server !== server) {
      unheard(holder)
    }
    if (answer.status === 412 || answer.status === 0) {
      return settle(version, takenAt, tries, source, epoch, drafting)
    }
    if (answer.status === 404) {
      outside(version.iri)
      return 'outside'
    }
    if (answer.status === MISDIRECTED) {
      closed(answer) && gone.add(holder.conn)
      claims.delete(holder.conn)
      if (leaving || tries >= RETRIES) {
        leaving || later(version)
        return 'unsaved'
      }
      return attempt(version, undefined, tries + 1, source, epoch, drafting)
    }
    if (answer.status === 404) {
      outside(version.iri)
      return 'outside'
    }
    const refused = [401, 403].includes(answer.status)
    const invalid = answer.status >= 400 && answer.status < 500 && !refused
    const reported = invalid && !!version.invalid
    if (invalid) {
      const wait = Math.min((version.invalid?.wait ?? RETRY_MS / 2) * 2, MAX_INVALID_WAIT_MS)
      version.invalid = { wait, until: clock.now() + wait }
    }
    reported || failed(version, answer.status, holder.conn, answer.status === 422 ? invalidReason({ data: answer.body }) : undefined)
    if (refused) {
      claims.delete(holder.conn)
      gone.add(holder.conn)
    }
    if (answer.status >= 500 || refused) {
      later(version)
    }
    return 'failed'
  }

  async function settle(version: Version, takenAt: number, tries: number, source: Y.Doc, epoch: number, drafting: boolean): Promise<SaveOutcome> {
    const fresh = await reread(version)
    if (state !== 'owning') {
      return 'stopped'
    }
    if (!fresh) {
      later(version)
      return 'failed'
    }
    const found = classify({ term, sent, reread: fresh, held: { version: version.component.version, live: version.live && !version.published } })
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
      pipeline.moved()
      return 'moved'
    }
    if ('outside' in found) {
      outside(version.iri)
      return 'outside'
    }
    fresh.row && (version.row = fresh.row)
    version.component = { version: fresh.version, html: fresh.html }
    if (tries >= RETRIES) {
      later(version)
      return 'failed'
    }
    return attempt(version, undefined, tries + 1, source, epoch, drafting)
  }

  function makesDraft(version: Version) {
    return version.live && version.publishable && ![...versions.values()].some(other => !other.live)
  }

  function save(iri: string, leaving?: Holder, source?: Y.Doc): Promise<SaveOutcome> {
    const version = versions.get(iri)
    if (!version) {
      return Promise.resolve('nothing')
    }
    if (version.held && !source) {
      leaving && (version.leaver = leaving)
      return Promise.resolve('unsaved')
    }
    if (version.spent && !source) {
      return Promise.resolve('nothing')
    }
    version.timer?.()
    version.timer = undefined
    if (!source && makesDraft(version) && texts.toHtml(version.doc) !== version.component.html) {
      leaving && (version.leaver = leaving)
      return pipeline.handoff().then((made) => {
        made || later(version)
        return made ? 'saved' : 'unsaved'
      })
    }
    const epoch = version.epoch
    const run = version.queue.then(() => attempt(version, leaving, 0, source, source ? epoch : version.epoch))
    version.queue = run.catch(() => {})
    return run
  }

  function versionOfRoom(room: string) {
    const parsed = parseRoom(room)
    return parsed && versions.get(parsed.iri)
  }

  function stale(at: string, room: string) {
    const parsed = parseRoom(room)
    if (!parsed || !ready) {
      return false
    }
    const version = versions.get(parsed.iri)
    if (version?.held) {
      return false
    }
    if (version && parsed.epoch < version.epoch) {
      publish({ type: 'moved', term, server: at, room, epoch: version.epoch })
      return true
    }
    if (version) {
      return false
    }
    const to = forwarded.get(parsed.iri)
    const live = versions.get(to ?? text.iri)
    if (!live) {
      publish({ type: 'ended', term, room, name: text.iri })
      return true
    }
    if (to) {
      publish({ type: 'moved', term, server: at, room, epoch: live.epoch, name: live.iri })
      return true
    }
    pipeline.running || goneOrDrafted(parsed.iri, at, room)
    return true
  }

  async function goneOrDrafted(iri: string, at: string, room: string) {
    if (checking.has(iri)) {
      return
    }
    checking.add(iri)
    const [published, asked] = await Promise.all([readComponent(text.iri, true), request({ kind: 'read', iri, background: true }, iri)])
    checking.delete(iri)
    if (state !== 'owning' || versions.has(iri)) {
      return
    }
    if (published && draftOf(published) === iri) {
      pipeline.moved()
      return
    }
    const live = versions.get(text.iri)
    if (asked.status !== 404 || !live) {
      return
    }
    forwarded.set(iri, text.iri)
    new Set([at, server, ...remote.keys()]).forEach(to => publish({ type: 'moved', term, server: to, room, epoch: live.epoch, name: live.iri }))
    publish({ type: 'ended', term, room, name: live.iri })
  }

  function heard(raw: string) {
    const message = decodeMessage('op', raw)
    message && heardOp(message)
  }

  function heardOp(message: Op) {
    if (state !== 'owning') {
      return
    }
    switch (message.type) {
      case 'start':
        return pipeline.start(message)
      case 'ack':
      case 'reply':
      case 'done':
        return pipeline.heard(message)
      case 'typed':
        if (!stale(message.server, message.room)) {
          gone.delete(message.conn)
          claims.set(message.conn, { server: message.server, conn: message.conn, room: message.room, at: clock.now() })
        }
        return
      case 'here':
        message.server !== server && remote.set(message.server, message.conns)
        settleSpent()
        Object.keys(message.conns).forEach(conn => gone.delete(conn))
        Object.values(message.conns).forEach(room => stale(message.server, room))
        if (Object.keys(message.conns).length) {
          unread && outside(text.iri)
          versions.forEach(version => version.stranded && !version.timer && changed(version))
        }
        return
      case 'left': {
        const version = versionOfRoom(message.room)
        if (!version || version.room !== message.room) {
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
        pipeline.refuse(message.room, message.clientIds, message.undo)
        return
      case 'refresh':
        versions.has(message.iri) && pipeline.outside(message.iri)
        return
      case 'owner':
        message.term > term && standDown()
    }
  }

  function unload() {
    pipeline.stop('stood down')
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
    hooks.log?.('stand-down', { term, server })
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
    heardLocal: heardOp,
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
        versions.forEach(version => stopping.unloading(version))
        await release()
      }, () => [...versions.values()], within, warn)
    },
  }
}

export type Owner = ReturnType<typeof createOwner>
