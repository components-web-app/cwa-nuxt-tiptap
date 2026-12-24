// Loads one field's shared document from the API and saves it back, applying what others stored meanwhile and keeping what it replaced for whoever typed, for as long as they may answer, also for its own windows when it learns late of a change another server applied, and answering for its own windows that left while another server applied it.
import * as Y from 'yjs'
import type { Texts } from './text'
import { decodeUpdate, encodeUpdate } from './encoded-update'
import { adopt, createRecords, decodeState, emptyLedger, encodeState, LEDGER, ledgerOf, outsideOf, setLedger, waitsIn } from './records'
import type { Group, Ledger, Mark, Place, Replaced } from './records'
import { createServerStates, mineOf, setMine, statesOf } from './server-state'
import { CATCH_UP_MS } from '../linking/peer-catch-up'
import type { ServerStates } from './server-state'

type Html = string | null | undefined
interface Item { '@id': string, '_metadata'?: { version?: number, lastWrite?: { userId?: string } }, [field: string]: any }

export interface FieldApi {
  resource: (cookie: string, iri: string) => Promise<Item>
  write: (cookie: string, iri: string, version: number | undefined, body: Record<string, unknown>) => Promise<Item>
  state: (cookie: string, iri: string, field: string) => Promise<Item | undefined>
  createState: (cookie: string, iri: string, field: string, body: Record<string, unknown>) => Promise<Item>
}

const TRIES = 8
const KEPT = 3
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

export function createSharedField(doc: Y.Doc, published: string, field: string, api: FieldApi, texts: Texts, origin: unknown, { refused = () => {}, outside = () => {}, windows = () => [], catchUp = async () => [], records = createRecords(), states = createServerStates(records) }: { refused?: (status: number) => void, outside?: (html: Html) => void, windows?: () => number[], catchUp?: () => Promise<number[]>, records?: Y.Doc, states?: ServerStates } = {}) {
  let stored: { iri: string, version: number | undefined, html: Html, item: Item } | undefined
  let state: { iri: string, version: number | undefined, sent?: string } | undefined

  type At = { iri: string, version: number | undefined }
  const isLive = (at: At) => at.iri === published
  const same = (one: At, other: At) => one.iri === other.iri && one.version === other.version
  const placeOf = (item: Item): Place => ({ iri: item['@id'], version: versionOf(item), html: item[field] })
  const ledger = () => ledgerOf(records)
  const asking = outsideOf(records)

  function after(place: At, other: At, next = false) {
    if (place.iri !== other.iri) {
      return !next || place.version === 1 || isLive(place)
    }
    return next ? (other.version ?? 0) + 1 === place.version : (other.version ?? 0) < (place.version ?? 0)
  }

  function remember(held: Ledger, place: Place): Ledger {
    const was = held.at
    const moved = !!was && was.iri !== place.iri
    const kept = [...isLive(place) ? [] : held.kept, ...moved ? [was] : []].filter(other => other.iri !== place.iri)
    return { ...held, at: place, claims: held.claims.filter(claim => !after(place, claim)), kept: kept.slice(-KEPT) }
  }

  function claimed(held: Ledger, html: Html): Ledger {
    const claim = { iri: stored!.iri, version: stored!.version, hash: texts.hash(html) }
    if (stored!.html === html || held.claims.some(other => same(other, claim) && other.hash === claim.hash)) {
      return held
    }
    return { ...held, claims: [...held.claims.filter(other => other.iri !== claim.iri || (other.version ?? 0) >= (claim.version ?? 0)), claim] }
  }

  function readState(item: Item) {
    const { update, pending, ledger: read } = decodeState(item.state)
    return { update, pending, ledger: { ...read, basedOn: versionOf(item) } }
  }

  let landed: Uint8Array | undefined

  function takeState(item: Item, html?: Place) {
    state = { iri: item['@id'], version: versionOf(item) }
    const { update, pending, ledger: read } = readState(item)
    const unlanded = !html || (!!read.at && same(read.at, html) && (read.at.html ?? '') === (html.html ?? ''))
    landed = pending && !unlanded ? Y.mergeUpdates([update, pending]) : update
    const missed = missedBy(read.outside, Y.snapshot(doc), texts.toHtml(doc))
    Y.applyUpdate(doc, landed, origin)
    adopt(records, read, read.basedOn, origin)
    missed()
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

  function moved(place: Place, gone?: Html) {
    if (gone !== undefined) {
      return isLive(place) && texts.hash(gone) === texts.hash(place.html)
    }
    const { at, kept } = ledger()
    return isLive(place) && [...at ? [at] : [], ...kept].some(saved => !isLive(saved) && texts.hash(saved.html) === texts.hash(place.html))
  }

  const idOf = (place: Place) => `${isLive(place) ? 'l' : place.iri} ${place.version}`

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

  async function takeResource(cookie: string, item: Item, stateItem: Item | undefined, gone?: Html) {
    const place = placeOf(item)
    const was = stored
    stored = { ...place, item }
    if (!stateItem || isKnown(place) || moved(place, gone) || texts.shows(doc, place.html)) {
      const { at } = ledger()
      const known = !!at && same(at, place)
      known || setLedger(records, remember(ledger(), place), origin)
      return true
    }
    if (gone !== undefined && [ledger().at, ...ledger().kept].some(saved => saved && same(saved, place))) {
      return await writeTaken(cookie, place.html, (taken, held) => {
        texts.replace(taken, place.html)
        return [remember(held, place), () => ASKED.forEach(key => asking.delete(key))]
      }) || (stored = was, false)
    }
    setMine(states, { applying: true })
    try {
      const elsewhere = await catchUp()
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
    try {
      const written = await api.write(cookie, state!.iri, state!.version, { state: encodeState(taken, next, lands ? undefined : landed), htmlHash: texts.hash(html) })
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
      if (!replaced || replaced.kept || replaced.id !== id || at < 0 || replaced.htmls[at]!.kept || replaced.htmls[at]!.asked.every(window => replaced.answered?.includes(window))) {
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

  function namedDraft(stateItem: Item | undefined) {
    const held = ledger()
    const read = stateItem && (held.basedOn === undefined || (versionOf(stateItem) ?? 0) > held.basedOn) ? readState(stateItem).ledger : held
    return read.at && !isLive(read.at) ? read.at : undefined
  }

  async function heldDraftOr(cookie: string, item: Item, stateItem: Item | undefined): Promise<{ item: Item, gone?: Html }> {
    const named = namedDraft(stateItem)
    const iri = named?.iri ?? stored?.iri
    if (!iri || iri === published || item['@id'] !== published) {
      return { item }
    }
    try {
      return { item: await api.resource(cookie, iri) }
    }
    catch (error) {
      if (statusOf(error) !== 404) {
        throw error
      }
      return { item, gone: named && (named.html ?? '') }
    }
  }

  async function read(cookie: string) {
    for (let tries = 0; ; tries++) {
      const before = await api.state(cookie, published, field)
      const { item, gone } = await heldDraftOr(cookie, await api.resource(cookie, published), before)
      const after = await api.state(cookie, published, field)
      if ((before && versionOf(before)) === (after && versionOf(after)) || tries === TRIES) {
        return { item, gone, stateItem: after }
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

  async function refresh(cookie: string, loading = false) {
    for (let tries = 0; tries < TRIES; tries++) {
      const { item, gone, stateItem } = await read(cookie)
      stateItem && takeState(stateItem, placeOf(item))
      loading && await dropUnanswerable()
      if (await takeResource(cookie, item, stateItem, gone)) {
        return { item, stateItem }
      }
    }
    throw new Error('Others kept saving first')
  }

  async function load(cookie: string) {
    loaded = true
    const { item, stateItem } = await refresh(cookie, true)
    if (stateItem) {
      return
    }
    const seeded = new Y.Doc()
    Y.applyUpdate(seeded, texts.seed(item[field]))
    try {
      const created = await api.createState(cookie, published, field, { state: encodeState(seeded, remember(emptyLedger(), placeOf(item))), htmlHash: texts.hash(item[field]) })
      takeState(created)
    }
    catch (error) {
      const status = statusOf(error)
      if ((status !== 422 && status !== 500) || asInvalid(error)) {
        throw error
      }
      if (!(await refresh(cookie)).stateItem && status === 500) {
        throw error
      }
    }
    finally {
      seeded.destroy()
    }
  }

  async function saveState(cookie: string, html: Html, lands?: Uint8Array) {
    const held = claimed(ledger(), html)
    const base = lands ?? (stored!.html !== html ? landed : undefined)
    const whole = Y.encodeStateAsUpdate(doc)
    const body = { state: encodeState(doc, held, base), htmlHash: texts.hash(html) }
    const sent = `${body.htmlHash}#${body.state}`
    if (state?.sent === sent) {
      return true
    }
    try {
      const item = state ? await api.write(cookie, state.iri, state.version, body) : await api.createState(cookie, published, field, body)
      state = { iri: item['@id'], version: versionOf(item), sent }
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
      const item = await api.write(cookie, stored!.iri, stored!.version, { [field]: html })
      stored = { ...placeOf(item), item }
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

  async function save(cookie: string) {
    for (let tries = 0; tries < TRIES; tries++) {
      const html = texts.shows(doc, stored!.html) ? stored!.html : texts.toHtml(doc)
      const saving = Y.encodeSnapshot(Y.snapshot(doc))
      const lands = Y.encodeStateAsUpdate(doc)
      if (await saveState(cookie, html) && await saveHtml(cookie, html, saving)) {
        for (let again = 0; again < TRIES && !await saveState(cookie, stored!.html, lands); again++);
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
    if (!stored || !typedHere) {
      return false
    }
    return ![stored.html, ...newer() ? [ledger().at!.html] : []].some(html => texts.shows(doc, html))
  }

  return { load, save, refresh, newer, keepMine, useTheirs, left, answeredCatchUp, redisBack, caughtUp, waiting: () => waitsIn(records, states), unsaved, stored: () => stored && withoutWriter(stored.item) }
}
