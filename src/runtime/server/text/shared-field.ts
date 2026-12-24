// Loads one version's shared document of a field from the API and saves it back in that version's entry of the state, applying what others stored meanwhile and keeping what it replaced for whoever typed, for as long as they may answer, also for its own windows when it learns late of a change another server applied, and answering for its own windows that left while another server applied it; hands its windows on to the draft its save made, and ends once its version is gone.
import * as Y from 'yjs'
import type { Texts } from './text'
import { decodeUpdate, encodeUpdate } from './encoded-update'
import { adopt, createRecords, decodeEntry, emptyLedger, encodeEntry, encodeRow, LEDGER, ledgerOf, outsideOf, readRow, setLedger, waitsIn } from './records'
import type { Group, Ledger, Mark, Place, Replaced, Row } from './records'
import { createServerStates, mineOf, setMine, statesOf } from './server-state'
import { CATCH_UP_MS } from '../linking/peer-catch-up'
import type { ServerStates } from './server-state'

type Html = string | null | undefined
interface Version { published?: boolean }
interface Item { '@id': string, 'publishedResource'?: string, 'draftResource'?: string, '_metadata'?: { version?: number, lastWrite?: { userId?: string }, publishable?: { published?: boolean } }, [field: string]: any }

export interface FieldApi {
  resource: (cookie: string, iri: string, version?: Version) => Promise<Item>
  write: (cookie: string, iri: string, version: number | undefined, body: Record<string, unknown>, of?: Version) => Promise<Item>
  state: (cookie: string, iri: string, field: string) => Promise<Item | undefined>
  createState: (cookie: string, iri: string, field: string, body: Record<string, unknown>) => Promise<Item>
}

const TRIES = 8
const ASKED = ['replaced', 'since']
export const ASKING_MS = 2 * 60_000

export function statusOf(error: unknown) {
  return (error as { status?: number, response?: { status?: number } })?.response?.status ?? (error as { status?: number })?.status
}

export function retried(error: unknown) {
  return ![422, 428].includes(statusOf(error)!)
}

function versionOf(item: Item) {
  return item._metadata?.version
}

const CONFLICTS = ['component', 'pageData']

function invalidReason(error: unknown) {
  const violations: { propertyPath?: string, message?: string }[] = (error as { data?: { violations?: [] } }).data?.violations ?? []
  return violations.filter(({ propertyPath }) => !CONFLICTS.includes(propertyPath ?? '')).map(({ propertyPath, message }) => `${propertyPath}: ${message}`).join('; ')
}

function asInvalid(error: unknown) {
  const reason = statusOf(error) === 422 && invalidReason(error)
  return reason ? Object.assign(error as object, { reason }) : undefined
}

function withoutWriter(item: Item): Item {
  const lastWrite = item._metadata?.lastWrite
  if (!lastWrite) {
    return item
  }
  const { userId: _userId, ...write } = lastWrite
  return { ...item, _metadata: { ...item._metadata, lastWrite: write } }
}

export class TextEnded extends Error {
  override name = 'TextEnded'
  constructor(iri: string) {
    super(`${iri} is gone`)
  }
}

export interface EndedFor { window: number, mine: Html }

export function createSharedField(doc: Y.Doc, iri: string, field: string, api: FieldApi, texts: Texts, origin: unknown, { refused = () => {}, outside = () => {}, windows = () => [], catchUp = async () => [], records = createRecords(), states = createServerStates(records), moved = () => {}, ended = () => {} }: { refused?: (status: number) => void, outside?: (html: Html) => void, windows?: () => number[], catchUp?: () => Promise<number[]>, records?: Y.Doc, states?: ServerStates, moved?: (to: string) => void, ended?: (typed: EndedFor[]) => void } = {}) {
  let stored: { iri: string, version: number | undefined, html: Html, item: Item } | undefined
  let state: { iri: string, version: number | undefined, sent?: string } | undefined
  let owner: string | undefined
  let published: boolean | undefined
  let others: Row = {}
  let finished: { movedTo?: string, ended?: true } | undefined
  let draftAtLoad: string | undefined
  let goneMove: string | undefined
  let fresh = true

  type At = { iri: string, version: number | undefined }
  const same = (one: At, other: At) => one.iri === other.iri && one.version === other.version
  const placeOf = (item: Item): Place => ({ iri: item['@id'], version: versionOf(item), html: item[field] })
  const ledger = () => ledgerOf(records)
  const asking = outsideOf(records)

  function after(place: At, other: At, next = false) {
    return next ? (other.version ?? 0) + 1 === place.version : (other.version ?? 0) < (place.version ?? 0)
  }

  function remember(held: Ledger, place: Place): Ledger {
    return { ...held, at: place, claims: held.claims.filter(claim => !after(place, claim)) }
  }

  function claimed(held: Ledger, html: Html): Ledger {
    const claim = { iri: stored!.iri, version: stored!.version, hash: texts.hash(html) }
    if (stored!.html === html || held.claims.some(other => same(other, claim) && other.hash === claim.hash)) {
      return held
    }
    return { ...held, claims: [...held.claims.filter(other => (other.version ?? 0) >= (claim.version ?? 0)), claim] }
  }

  let landed: Uint8Array | undefined
  let unlandedElsewhere: Uint8Array | undefined
  let typedPast: number[] = []

  function clientsPast(base: Uint8Array, whole: Uint8Array) {
    const before = Y.decodeStateVector(Y.encodeStateVectorFromUpdate(base))
    return [...Y.decodeStateVector(Y.encodeStateVectorFromUpdate(whole))].filter(([client, clock]) => clock > (before.get(client) ?? 0)).map(([client]) => client)
  }

  function rowOf(item: Item) {
    const { [iri]: own, ...rest } = readRow(item.state)
    others = rest
    const from = owner !== iri ? rest[owner!] : undefined
    if (from?.ledger.movedTo === iri) {
      const { update, pending } = decodeEntry(from)
      Y.applyUpdate(doc, pending ? Y.mergeUpdates([update, pending]) : update, origin)
    }
    return own
  }

  function takeState(item: Item, html?: Place) {
    state = { iri: item['@id'], version: versionOf(item) }
    const own = rowOf(item)
    if (!own) {
      return false
    }
    const { update, pending, ledger: entry } = decodeEntry(own)
    const read = { ...entry, basedOn: versionOf(item) }
    const unlanded = !html || (!!read.at && same(read.at, html) && (read.at.html ?? '') === (html.html ?? ''))
    landed = pending && !unlanded ? Y.mergeUpdates([update, pending]) : update
    typedPast = pending ? clientsPast(update, Y.mergeUpdates([update, pending])) : []
    unlandedElsewhere = pending && unlanded && !(goneMove && entry.movedTo === goneMove) ? pending : undefined
    const missed = missedBy(read.outside, Y.snapshot(doc), texts.toHtml(doc))
    Y.applyUpdate(doc, landed, origin)
    adopt(records, read, read.basedOn, origin)
    missed()
    return true
  }

  function stateOf(whole: Uint8Array, held: Ledger, lands?: Uint8Array, beside: Row = {}) {
    const entry = unlandedElsewhere ? encodeEntry(Y.mergeUpdates([whole, unlandedElsewhere]), held, lands ?? whole) : encodeEntry(whole, held, lands)
    return encodeRow({ ...beside, ...others, [iri]: entry })
  }

  const withoutMark = ({ outside: _outside, ...held }: Ledger): Ledger => held

  function missedBy(mark: Mark | undefined, held: Y.Snapshot, html: Html) {
    if (!mark || Y.snapshotContainsUpdate(held, decodeUpdate(mark.edit))) {
      return () => {}
    }
    const asked = typedSince(doc, decodeUpdate(mark.seen), [], unsavedErasers())
    return () => asked.length && askToo(mark, { html, asked })
  }

  function askToo(mark: Mark, group: Group) {
    const replaced = replacedOf()
    const open = replaced?.id === mark.id && !replaced.kept ? replaced : undefined
    const asked = group.asked.filter(window => !open?.asked.includes(window))
    asked.length && records.transact(() => asking.set('replaced', open
      ? { ...open, htmls: [...open.htmls, { html: group.html, asked }], asked: [...open.asked, ...asked], until: Math.max(open.until ?? 0, Date.now() + ASKING_MS) }
      : { id: mark.id, by: states.clientID, htmls: [{ html: group.html, asked }], theirs: mark.theirs, asked, until: Math.max(mark.until, Date.now() + ASKING_MS) } satisfies Replaced), origin)
  }

  let cutOff: { held: Y.Snapshot, html: Html } | undefined
  const redisBack = () => cutOff = { held: Y.snapshot(doc), html: texts.toHtml(doc) }
  const caughtUp = () => cutOff = undefined
  records.getMap(LEDGER).observe((_, transaction) => transaction.origin !== origin && missedBy(ledger().outside, cutOff?.held ?? Y.snapshot(doc), cutOff?.html ?? texts.toHtml(doc))())
  const dropMark = (event: Y.YMapEvent<unknown>) => {
    const closed = event.changes.keys.get('replaced')?.oldValue as Replaced | undefined
    const mark = ledger().outside
    closed && mark?.id === closed.id && (!replacedOf() || replacedOf()!.kept || replacedOf()!.id !== closed.id) && setLedger(records, withoutMark(ledger()), origin)
  }
  asking.observe(dropMark)

  function isKnown(place: Place) {
    const { at, claims } = ledger()
    return (!!at && same(at, place) && (at.html ?? '') === (place.html ?? '')) || claims.some(claim => claim.hash === texts.hash(place.html) && after(place, claim, true))
  }

  const savedOf = () => {
    const saved = asking.get('saved')
    return saved instanceof Uint8Array ? Y.decodeSnapshot(saved) : Y.emptySnapshot
  }

  let typedHere: Uint8Array | undefined
  const takenOut = new Map<number, [number, number][]>()
  doc.on('update', (update: Uint8Array, by: unknown) => {
    if (by !== origin && (by as { source?: string } | null)?.source !== 'redis') {
      typedHere = typedHere ? Y.mergeUpdates([typedHere, update]) : update
    }
    if ((by as { source?: string } | null)?.source === 'connection' && waitsIn(records, states)) {
      const { from, to } = Y.parseUpdateMeta(update)
      to.forEach((end, client) => takenOut.set(client, [...takenOut.get(client) ?? [], [from.get(client) ?? 0, end]]))
    }
  })

  const unsavedErasers = () => statesOf(states).flatMap(({ erased }) => erased).filter(({ ds }) => !Y.snapshotContainsUpdate(savedOf(), decodeUpdate(ds))).map(({ window }) => window)

  asking.observe((event) => {
    const erased = mineOf(states).erased
    const unsaved = event.keysChanged.has('saved') ? erased.filter(({ ds }) => !Y.snapshotContainsUpdate(savedOf(), decodeUpdate(ds))) : erased
    unsaved.length < erased.length && setMine(states, { erased: unsaved })
  })

  function forgetSavedTyping() {
    typedHere && Y.snapshotContainsUpdate(savedOf(), typedHere) && (typedHere = undefined)
  }

  function typedSince(target: Y.Doc, vector: unknown, elsewhere: number[], erased: number[] = []) {
    const before = vector instanceof Uint8Array ? Y.decodeStateVector(vector) : new Map<number, number>()
    const now = Y.decodeStateVector(Y.encodeStateVector(target))
    const kept = (client: number) => {
      let from = before.get(client) ?? 0
      for (const [start, end] of [...takenOut.get(client) ?? []].sort(([one], [two]) => one - two)) {
        if (start > from) {
          break
        }
        from = Math.max(from, end)
      }
      return from < (now.get(client) ?? 0) || erased.includes(client)
    }
    return [...new Set([...windows(), ...elsewhere])].filter(kept)
  }

  const idOf = (place: Place) => `${place.iri} ${place.version}`

  function keepReplaced(target: Y.Doc, place: Place, elsewhere: number[]) {
    const asked = typedSince(target, Y.encodeStateVector(savedOf().sv), elsewhere, unsavedErasers())
    const before = replacedOf()
    if (!asked.length) {
      return () => {}
    }
    const unchanged = before && !typedSince(target, asking.get('since'), elsewhere).length
    const here = windows()
    const html = texts.toHtml(target)
    const since = Y.encodeStateVector(target)
    return () => {
      const still = asked.filter(window => !here.includes(window) || windows().includes(window))
      if (still.length) {
        asking.set('replaced', { id: idOf(place), by: states.clientID, htmls: unchanged ? before.htmls : [{ html, asked: still }], theirs: texts.plain(place.html), asked: still, until: Date.now() + ASKING_MS } satisfies Replaced)
        asking.set('since', since)
      }
    }
  }

  const replacedOf = () => asking.get('replaced') as Replaced | undefined
  const questionOpen = () => {
    const replaced = replacedOf()
    return !!replaced && !replaced.kept && Date.now() < (replaced.until ?? Infinity) && replaced.htmls.some(group => !group.kept && group.asked.some(window => !replaced.answered?.includes(window)))
  }
  let closing: { id: string, timer: ReturnType<typeof setTimeout> } | undefined
  let loaded = false

  function close(id: string) {
    const replaced = replacedOf()
    replaced?.id === id && !replaced.kept && records.transact(() => asking.delete('replaced'), origin)
  }

  function closeOnTime() {
    const replaced = replacedOf()
    const id = replaced && !replaced.kept && (replaced.by === states.clientID || (loaded && !states.getStates().has(replaced.by))) ? replaced.id : undefined
    if (closing?.id === id) {
      return
    }
    closing && clearTimeout(closing.timer)
    closing = undefined
    const left = (replaced?.until ?? 0) - Date.now()
    if (id && left <= 0) {
      close(id)
    }
    else if (id) {
      const timer = setTimeout(() => close(id), left)
      timer.unref?.()
      closing = { id, timer }
    }
  }
  asking.observe(closeOnTime)
  states.on('change', closeOnTime)
  const stopClosing = () => closing && clearTimeout(closing.timer)
  doc.on('destroy', stopClosing)
  records.on('destroy', stopClosing)

  function answerFor(clients: number[], id?: string) {
    const replaced = replacedOf()
    if (!replaced || replaced.kept || (id !== undefined && replaced.id !== id) || !clients.some(client => replaced.asked.includes(client))) {
      return false
    }
    settle({ ...replaced, answered: answeredBy(replaced, clients) })
    return true
  }

  const answeredBy = (replaced: Replaced, clients: number[]) => [...new Set([...replaced.answered ?? [], ...clients.filter(client => replaced.asked.includes(client))])]

  function settle(replaced: Replaced) {
    const open = !replaced.asked.every(window => replaced.answered?.includes(window))
    const kept = replaced.htmls.some(group => group.kept)
    records.transact(() => open || kept ? asking.set('replaced', open ? replaced : { ...replaced, kept: true }) : asking.delete('replaced'), origin)
  }

  const useTheirs = (id: string, client: number) => answerFor([client], id)
  const applyingAnywhere = () => statesOf(states).some(({ applying }) => applying)
  const departed = new Map<number, string | undefined>()
  let answeredUntil = 0
  const departing = () => applyingAnywhere() || Date.now() < answeredUntil
  const answeredCatchUp = () => {
    answeredUntil = Date.now() + CATCH_UP_MS
  }

  function left(clients: number[]) {
    const open = replacedOf()?.id
    departing() && clients.forEach(client => departed.set(client, open))
    return answerFor(clients)
  }

  async function answerDeparted() {
    departing() || departed.clear()
    const replaced = replacedOf()
    const gone = replaced && !replaced.kept ? [...departed].filter(([window, open]) => open !== replaced.id && !windows().includes(window)).map(([window]) => window) : []
    if (gone.length) {
      gone.forEach(window => departed.delete(window))
      const elsewhere = await catchUp()
      answerFor(gone.filter(window => !elsewhere.includes(window)), replaced!.id)
    }
  }
  const answerDepartedQuietly = () => answerDeparted().catch(() => {})
  asking.observe(answerDepartedQuietly)
  states.on('change', answerDepartedQuietly)

  async function takeResource(cookie: string, item: Item, own: boolean, beyond: number[] = []) {
    const place = placeOf(item)
    const was = stored
    stored = { ...place, item }
    if (!own || isKnown(place) || texts.shows(doc, place.html)) {
      const { at } = ledger()
      const known = !!at && same(at, place)
      known || setLedger(records, remember(ledger(), place), origin)
      return true
    }
    setMine(states, { applying: true })
    try {
      const elsewhere = [...await catchUp(), ...beyond]
      const written = await writeTaken(cookie, place.html, (taken, held) => {
        const ask = keepReplaced(taken, place, elsewhere)
        texts.replace(taken, place.html)
        return [remember(held, place), ask]
      }, origin, () => setMine(states, { applying: false }), place)
      written ? outside(place.html) : stored = was
      return written
    }
    finally {
      mineOf(states).applying && setMine(states, { applying: false })
    }
  }

  async function writeTaken(cookie: string, html: Html, change: (taken: Y.Doc, held: Ledger) => [Ledger, () => void], as = origin, applied = () => {}, marking?: Place) {
    const taken = new Y.Doc()
    Y.applyUpdate(taken, Y.encodeStateAsUpdate(doc))
    const since = Y.encodeStateVector(taken)
    let [next, recorded]: [Ledger, () => void] = [ledger(), () => {}]
    taken.transact(() => {
      [next, recorded] = change(taken, next)
    })
    const edit = Y.encodeStateAsUpdate(taken, since)
    const whole = Y.encodeStateAsUpdate(taken)
    next = marking ? { ...next, outside: { id: idOf(marking), seen: encodeUpdate(since), edit: encodeUpdate(edit), theirs: texts.plain(marking.html), until: Date.now() + ASKING_MS } } : next
    const lands = texts.shows(taken, html)
    unlandedElsewhere = undefined
    try {
      const written = await api.write(cookie, state!.iri, state!.version, { state: stateOf(whole, next, lands ? undefined : landed), htmlHash: texts.hash(html) })
      state = { iri: written['@id'], version: versionOf(written) }
      lands && (landed = whole)
      records.transact(() => {
        setLedger(records, { ...next, basedOn: versionOf(written) }, origin)
        recorded()
      }, origin)
      Y.applyUpdate(doc, edit, as)
      applied()
      return true
    }
    catch (error) {
      if (![404, 412].includes(statusOf(error)!)) {
        throw error
      }
      return false
    }
    finally {
      taken.destroy()
    }
  }

  async function keepMine(cookie: string, id: string, windows: number[], by: unknown = origin) {
    for (let tries = 0; tries < TRIES; tries++) {
      const replaced = replacedOf()
      const at = replaced?.htmls.findIndex(({ asked }) => asked.some(window => windows.includes(window))) ?? -1
      if (finished || !replaced || replaced.kept || replaced.id !== id || at < 0 || replaced.htmls[at]!.kept || replaced.htmls[at]!.asked.every(window => replaced.answered?.includes(window))) {
        return false
      }
      const group = replaced.htmls[at]!
      if (await writeTaken(cookie, stored!.html, (taken, held) => {
        texts.replace(taken, group.html)
        return [held, () => {
          const now = replacedOf()
          now?.id === id && settle({ ...now, htmls: now.htmls.map((other, index) => index === at ? { ...other, kept: true } : other), answered: answeredBy(now, group.asked) })
        }]
      }, by)) {
        return true
      }
      await refresh(cookie)
    }
    throw new Error('Others kept saving first')
  }

  async function readResource(cookie: string) {
    const item = await api.resource(cookie, iri)
    if (item['@id'] === iri) {
      published = item._metadata?.publishable?.published !== false
      owner = item.publishedResource ?? iri
      return item
    }
    published = true
    owner = iri
    return { ...await api.resource(cookie, iri, { published: true }), draftResource: item['@id'] }
  }

  async function read(cookie: string) {
    owner ?? await readResource(cookie)
    for (let tries = 0; ; tries++) {
      const before = await api.state(cookie, owner!, field)
      const item = await readResource(cookie)
      const after = await api.state(cookie, owner!, field)
      if ((before && versionOf(before)) === (after && versionOf(after)) || tries === TRIES) {
        return { item, stateItem: after }
      }
    }
  }

  async function dropUnanswerable() {
    const replaced = replacedOf()
    const elsewhere = replaced && !replaced.kept ? await catchUp() : []
    const open = !!replaced?.asked.some(window => !replaced.answered?.includes(window) && elsewhere.includes(window))
    const dropped = ASKED.filter(key => asking.has(key) && !open)
    dropped.length && records.transact(() => dropped.forEach(key => asking.delete(key)), origin)
  }

  async function readOrEnd(cookie: string) {
    try {
      return await read(cookie)
    }
    catch (error) {
      if (statusOf(error) !== 404) {
        throw error
      }
      await end(cookie)
      throw new TextEnded(iri)
    }
  }

  async function refresh(cookie: string, loading = false) {
    if (finished?.ended) {
      throw new TextEnded(iri)
    }
    for (let tries = 0; tries < TRIES; tries++) {
      const { item, stateItem } = await readOrEnd(cookie)
      if (!stateItem) {
        others = {}
        state = undefined
      }
      const own = !!stateItem && takeState(stateItem, placeOf(item))
      const appeared = !fresh && item.draftResource !== draftAtLoad && item.draftResource
      appeared && setLedger(records, { ...ledger(), movedTo: appeared }, origin)
      loading && await dropUnanswerable()
      if (await takeResource(cookie, item, own, loading && owner !== iri ? typedPast : [])) {
        return { item, stateItem, own }
      }
    }
    throw new Error('Others kept saving first')
  }

  function endedFor(): EndedFor[] {
    const replaced = replacedOf()
    const open = replaced && !replaced.kept ? replaced : undefined
    return typedSince(doc, Y.encodeStateVector(savedOf().sv), [], unsavedErasers()).map(window => ({ window, mine: open?.htmls.find(({ asked }) => asked.includes(window))?.html ?? texts.toHtml(doc) }))
  }

  function finish(how: { movedTo?: string, ended?: true }) {
    if (finished) {
      return
    }
    finished = how
    how.movedTo ? moved(how.movedTo) : ended(endedFor())
  }

  async function end(cookie: string) {
    const typed = endedFor()
    finished || setLedger(records, { ...ledger(), ended: true }, origin)
    if (!finished) {
      finished = { ended: true }
      ended(typed)
    }
    for (let tries = 0; tries < TRIES && state; tries++) {
      try {
        await api.write(cookie, state.iri, state.version, { state: encodeRow(others), htmlHash: texts.hash(stored?.html) })
        return
      }
      catch (error) {
        if (statusOf(error) !== 412) {
          return
        }
        const item = await api.state(cookie, owner!, field)
        state = item && { iri: item['@id'], version: versionOf(item) }
        item && rowOf(item)
      }
    }
  }

  records.getMap(LEDGER).observe(() => {
    const { movedTo, ended: gone } = ledger()
    if (fresh) {
      return
    }
    movedTo && movedTo !== goneMove && finish({ movedTo })
    gone && finish({ ended: true })
  })

  function seedFrom(item: Item): { seeded: Y.Doc, typedBeyond?: number[] } {
    const seeded = new Y.Doc()
    const from = owner !== iri && others[owner!]
    if (!from) {
      Y.applyUpdate(seeded, texts.seed(item[field]))
      return { seeded }
    }
    const { update, pending, ledger: before } = decodeEntry(from)
    Y.applyUpdate(seeded, pending ? Y.mergeUpdates([update, pending]) : update)
    const ownSave = !!before.at && before.claims.some(claim => same(claim, before.at!) && claim.hash === texts.hash(item[field]))
    if (ownSave || texts.shows(seeded, item[field])) {
      return { seeded }
    }
    return { seeded, typedBeyond: clientsPast(update, Y.encodeStateAsUpdate(seeded)) }
  }

  async function load(cookie: string) {
    loaded = true
    let { item, own } = await refresh(cookie, true)
    let typedBeyond: number[] | undefined
    for (let tries = 0; !own && tries < TRIES; tries++) {
      const { seeded, typedBeyond: beyond } = seedFrom(item)
      try {
        const body = { state: stateOf(Y.encodeStateAsUpdate(seeded), beyond ? emptyLedger() : remember(emptyLedger(), placeOf(item))), htmlHash: texts.hash(item[field]) }
        takeState(state ? await api.write(cookie, state.iri, state.version, body) : await api.createState(cookie, owner!, field, body))
        own = true
        typedBeyond = beyond
      }
      catch (error) {
        const status = statusOf(error)
        if (![412, 422, 500].includes(status!) || asInvalid(error)) {
          throw error
        }
        const again = await refresh(cookie, true)
        if (!again.stateItem && status === 500) {
          throw error
        }
        ;({ item, own } = again)
      }
      finally {
        seeded.destroy()
      }
    }
    typedBeyond && await takeResource(cookie, item, true, typedBeyond)
    const kept = Object.fromEntries(await pruned(cookie))
    Object.keys(kept).length < Object.keys(others).length && await dropOthers(cookie, kept)
    draftAtLoad = stored!.item.draftResource
    fresh = false
    const { movedTo } = ledger()
    movedTo === draftAtLoad ? movedTo && finish({ movedTo }) : goneMove = movedTo
    goneMove && (unlandedElsewhere = undefined)
  }

  async function dropOthers(cookie: string, kept: Row) {
    const own = readRow((await api.state(cookie, owner!, field))?.state)[iri]
    try {
      const item = await api.write(cookie, state!.iri, state!.version, { state: encodeRow({ ...kept, ...own && { [iri]: own } }), htmlHash: texts.hash(stored?.html) })
      state = { iri: item['@id'], version: versionOf(item) }
      others = kept
    }
    catch (error) {
      if (statusOf(error) !== 412) {
        throw error
      }
    }
  }

  async function pruned(cookie: string) {
    const kept = await Promise.all(Object.entries(others).map(async ([other, entry]) => {
      if (!published) {
        return other === owner ? [[other, entry] as const] : []
      }
      return api.resource(cookie, other).then(() => [[other, entry] as const], error => statusOf(error) === 404 ? [] : [[other, entry] as const])
    }))
    return kept.flat()
  }

  async function saveState(cookie: string, html: Html, whole: Uint8Array, lands?: Uint8Array, held = claimed(ledger(), html), beside: Row = {}) {
    const base = lands ?? (stored!.html !== html ? landed : undefined)
    const body = { state: stateOf(whole, held, base, beside), htmlHash: texts.hash(html) }
    const sent = `${body.htmlHash}#${body.state}`
    if (state?.sent === sent) {
      return true
    }
    try {
      const item = state ? await api.write(cookie, state.iri, state.version, body) : await api.createState(cookie, owner!, field, body)
      state = { iri: item['@id'], version: versionOf(item), sent }
      others = { ...beside, ...others }
      landed = lands ?? (base ? landed : whole)
      setLedger(records, { ...held, basedOn: versionOf(item) }, origin)
      return true
    }
    catch (error) {
      if (![404, 412, 422].includes(statusOf(error)!) || asInvalid(error)) {
        throw error
      }
      refused(statusOf(error)!)
      state = undefined
      await refresh(cookie)
      return false
    }
  }

  async function saveHtml(cookie: string, html: Html, saving: Uint8Array) {
    if (stored!.html === html) {
      return true
    }
    try {
      const item = await api.write(cookie, stored!.iri, stored!.version, { [field]: html }, { published: !!stored!.item.draftResource })
      if (item['@id'] !== iri) {
        records.transact(() => {
          asking.set('saved', saving)
          replacedOf()?.kept && asking.delete('replaced')
        }, origin)
        return item
      }
      stored = { ...placeOf(item), item }
      unlandedElsewhere = undefined
      records.transact(() => {
        setLedger(records, remember(ledger(), placeOf(item)), origin)
        asking.set('saved', saving)
        replacedOf()?.kept && asking.delete('replaced')
      }, origin)
      return true
    }
    catch (error) {
      if (![404, 412].includes(statusOf(error)!)) {
        throw error
      }
      refused(statusOf(error)!)
      await refresh(cookie)
      return false
    }
  }

  let movedItem: Item | undefined

  async function handOff(cookie: string, item: Item, html: Html, whole: Uint8Array) {
    movedItem = item
    const draft = { [item['@id']]: encodeEntry(Y.encodeStateAsUpdate(doc), remember(emptyLedger(), placeOf(item)), whole) }
    for (let again = 0; again < TRIES && !await saveState(cookie, html, whole, undefined, { ...ledger(), movedTo: item['@id'] }, draft); again++);
    setLedger(records, { ...ledger(), movedTo: item['@id'] }, origin)
    forgetSavedTyping()
    finish({ movedTo: item['@id'] })
    return withoutWriter(item)
  }

  async function save(cookie: string) {
    if (finished?.ended) {
      throw new TextEnded(iri)
    }
    if (finished) {
      for (let again = 0; again < TRIES && !finished.ended && !await saveState(cookie, texts.toHtml(doc), Y.encodeStateAsUpdate(doc), undefined, ledger()); again++);
      return withoutWriter(movedItem ?? stored!.item)
    }
    if (stored!.item._metadata?.publishable?.published === true && !stored!.item.draftResource && questionOpen()) {
      return withoutWriter(stored!.item)
    }
    for (let tries = 0; tries < TRIES; tries++) {
      if (finished) {
        return save(cookie)
      }
      const html = texts.shows(doc, stored!.html) ? stored!.html : texts.toHtml(doc)
      const saving = Y.encodeSnapshot(Y.snapshot(doc))
      const lands = Y.encodeStateAsUpdate(doc)
      const htmlSaved = await saveState(cookie, html, lands) && await saveHtml(cookie, html, saving)
      if (htmlSaved && htmlSaved !== true) {
        return handOff(cookie, htmlSaved, html, lands)
      }
      if (htmlSaved) {
        for (let again = 0; again < TRIES && !await saveState(cookie, stored!.html, lands, lands); again++);
        forgetSavedTyping()
        return withoutWriter(stored!.item)
      }
    }
    throw new Error('Others kept saving first')
  }

  function newer() {
    const { at } = ledger()
    return !!stored && !!at && !same(at, stored) && after(at, stored)
  }

  function unsaved() {
    forgetSavedTyping()
    if (!stored || !typedHere || finished) {
      return false
    }
    return ![stored.html, ...newer() ? [ledger().at!.html] : []].some(html => texts.shows(doc, html))
  }

  return { load, save, refresh, newer, keepMine, useTheirs, left, answeredCatchUp, redisBack, caughtUp, waiting: () => waitsIn(records, states), unsaved, stored: () => stored && withoutWriter(movedItem ?? stored.item), finished: () => finished }
}
