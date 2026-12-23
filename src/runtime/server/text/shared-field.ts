// Loads one field's shared document from the API and saves it back, applying what others stored meanwhile and keeping what it replaced for whoever typed, for as long as they may answer.
import * as Y from 'yjs'
import type { Texts } from './text'
import { decodeUpdate, encodeUpdate } from './encoded-update'
import { OUTSIDE, waitsIn } from '../../co-editing/replaced'
import type { Replaced } from '../../co-editing/replaced'
import { STORED, storedDraft } from '../../co-editing/stored'

type Html = string | null | undefined
interface Item { '@id': string, '_metadata'?: { version?: number, lastWrite?: { userId?: string } }, [field: string]: any }

export interface FieldApi {
  resource: (cookie: string, iri: string) => Promise<Item>
  write: (cookie: string, iri: string, version: number | undefined, body: Record<string, unknown>) => Promise<Item>
  state: (cookie: string, iri: string, field: string) => Promise<Item | undefined>
  createState: (cookie: string, iri: string, field: string, body: Record<string, unknown>) => Promise<Item>
}

const TRIES = 8
const DRAFT_VERSIONS = 3
const PUBLISHABLE = '^'
const ASKED = ['applying', 'replaced', 'since']
export const ASKING_MS = 2 * 60_000

export function statusOf(error: unknown) {
  return (error as { status?: number, response?: { status?: number } })?.response?.status ?? (error as { status?: number })?.status
}

export function retried(error: unknown) {
  return statusOf(error) !== 422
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

export function createSharedField(doc: Y.Doc, published: string, field: string, api: FieldApi, texts: Texts, origin: unknown, { refused = () => {}, outside = () => {}, windows = () => [], catchUp = async () => [] }: { refused?: (status: number) => void, outside?: (html: Html) => void, windows?: () => number[], catchUp?: () => Promise<number[]> } = {}) {
  let stored: { iri: string, version: number | undefined, html: Html, item: Item } | undefined
  let state: { iri: string, version: number | undefined, sent?: string } | undefined

  const placeOf = (iri: string, version: number | undefined) => `${iri === published ? 'l' : iri} ${version}`
  const known = (target: Y.Doc) => target.getMap<string>(STORED)
  const publishable = (target: Y.Doc) => [...known(target).keys()].filter(key => key[0] === PUBLISHABLE)
  const entries = (target: Y.Doc) => [...known(target).keys()].filter(key => key[0] !== PUBLISHABLE).map((key) => {
    const [kind, version, hash] = key.slice(1).split(' ')
    return { key, claim: key[0] === '>', at: `${kind} ${version}`, hash }
  })
  const kindOf = (place: string) => place.split(' ')[0]
  const numberOf = (place: string) => Number(place.split(' ')[1])

  function after(place: string, other: string, next = false) {
    if (kindOf(place) !== kindOf(other)) {
      return !next || numberOf(place) === 1 || kindOf(place) === 'l'
    }
    return next ? numberOf(other) + 1 === numberOf(place) : numberOf(other) < numberOf(place)
  }

  function remember(target: Y.Doc, key: string, html: Html, from: string) {
    const draftKept = (entry: ReturnType<typeof entries>[number]) => !entry.claim && kindOf(from) !== 'l' && kindOf(entry.at) === kindOf(from) && numberOf(from) - numberOf(entry.at) < DRAFT_VERSIONS
    const replaces = (entry: ReturnType<typeof entries>[number]) => key[0] === '>' ? entry.claim && kindOf(entry.at) === kindOf(from) && numberOf(entry.at) < numberOf(from) : after(from, entry.at) && !draftKept(entry)
    const replaced = entries(target).filter(replaces)
    const earlier = key[0] === '@' ? replaced.filter(entry => !entry.claim && kindOf(entry.at) !== kindOf(from)) : []
    const newest = earlier.filter(entry => !earlier.some(other => kindOf(other.at) === kindOf(entry.at) && numberOf(other.at) > numberOf(entry.at)))
    target.transact(() => {
      key[0] === '@' && kindOf(from) === 'l' && publishable(target).forEach(kept => known(target).delete(kept))
      newest.forEach(entry => known(target).set(`${PUBLISHABLE}${entry.at}`, known(target).get(entry.key) ?? ''))
      publishable(target).slice(0, -DRAFT_VERSIONS).forEach(kept => known(target).delete(kept))
      replaced.forEach(entry => known(target).delete(entry.key))
      known(target).set(key, html ?? '')
    }, origin)
  }

  function takeState(item: Item) {
    state = { iri: item['@id'], version: versionOf(item) }
    Y.applyUpdate(doc, decodeUpdate(item.state), origin)
  }

  function isKnown(place: string, html: Html) {
    return known(doc).get(`@${place}`) === (html ?? '') || entries(doc).some(entry => entry.claim && entry.hash === texts.hash(html) && after(place, entry.at, true))
  }

  const outsideOf = (target: Y.Doc) => target.getMap<unknown>(OUTSIDE)
  const savedOf = (target: Y.Doc) => {
    const saved = outsideOf(target).get('saved')
    return saved instanceof Uint8Array ? Y.decodeSnapshot(saved) : Y.emptySnapshot
  }

  let typedHere: Uint8Array | undefined
  const takenOut = new Map<number, [number, number][]>()
  doc.on('update', (update: Uint8Array, by: unknown) => {
    if (by !== origin && (by as { source?: string } | null)?.source !== 'redis') {
      typedHere = typedHere ? Y.mergeUpdates([typedHere, update]) : update
    }
    if ((by as { source?: string } | null)?.source === 'connection' && waitsIn(outsideOf(doc))) {
      const { from, to } = Y.parseUpdateMeta(update)
      to.forEach((end, client) => takenOut.set(client, [...takenOut.get(client) ?? [], [from.get(client) ?? 0, end]]))
    }
  })

  function forgetSavedTyping() {
    typedHere && Y.snapshotContainsUpdate(savedOf(doc), typedHere) && (typedHere = undefined)
  }

  function typedSince(target: Y.Doc, vector: unknown, elsewhere: number[]) {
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
      return from < (now.get(client) ?? 0)
    }
    return [...new Set([...windows(), ...elsewhere])].filter(kept)
  }

  function moved(place: string, html: Html, gone?: string[]) {
    if (gone) {
      return kindOf(place) === 'l' && gone.some(draft => texts.hash(draft) === texts.hash(html))
    }
    const kept = publishable(doc).filter(key => kindOf(key.slice(1)) !== 'l' || numberOf(key.slice(1)) < numberOf(place))
    const saved = [...entries(doc).filter(entry => !entry.claim && kindOf(entry.at) !== 'l').map(entry => entry.key), ...kept]
    return kindOf(place) === 'l' && saved.some(key => texts.hash(known(doc).get(key)) === texts.hash(html))
  }

  function keepReplaced(target: Y.Doc, place: string, html: Html, elsewhere: number[]) {
    const map = outsideOf(target)
    const asked = typedSince(target, Y.encodeStateVector(savedOf(target).sv), elsewhere)
    const before = map.get('replaced') as Replaced | undefined
    if (!asked.length) {
      return
    }
    const same = before && !typedSince(target, map.get('since'), elsewhere).length
    map.set('replaced', { id: place, html: same ? before.html : texts.toHtml(target), theirs: texts.plain(html), asked, until: Date.now() + ASKING_MS })
    map.set('since', Y.encodeStateVector(target))
  }

  const replacedOf = (target: Y.Doc) => outsideOf(target).get('replaced') as Replaced | undefined
  let closing: { id: string, timer: ReturnType<typeof setTimeout> } | undefined

  function close(id: string) {
    const replaced = replacedOf(doc)
    replaced?.id === id && !replaced.kept && doc.transact(() => outsideOf(doc).delete('replaced'), origin)
  }

  function closeOnTime() {
    const replaced = replacedOf(doc)
    const id = replaced && !replaced.kept ? replaced.id : undefined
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
  outsideOf(doc).observe(closeOnTime)
  doc.on('destroy', () => closing && clearTimeout(closing.timer))

  function answerFor(clients: number[], id?: string) {
    const replaced = replacedOf(doc)
    if (!replaced || replaced.kept || (id !== undefined && replaced.id !== id) || !clients.some(client => replaced.asked.includes(client))) {
      return false
    }
    const answered = [...new Set([...replaced.answered ?? [], ...clients.filter(client => replaced.asked.includes(client))])]
    doc.transact(() => replaced.asked.every(window => answered.includes(window)) ? outsideOf(doc).delete('replaced') : outsideOf(doc).set('replaced', { ...replaced, answered }), origin)
    return true
  }

  const useTheirs = (id: string, client: number) => answerFor([client], id)
  const left = (clients: number[]) => answerFor(clients)

  async function takeResource(cookie: string, item: Item, stateItem: Item | undefined, gone?: string[]) {
    const [html, place]: [Html, string] = [item[field], placeOf(item['@id'], versionOf(item))]
    const was = stored
    stored = { iri: item['@id'], version: versionOf(item), html, item }
    if (!stateItem || isKnown(place, html) || moved(place, html, gone) || texts.shows(doc, html)) {
      const named = storedDraft(doc)
      named && named.iri !== kindOf(place) && remember(doc, `@${place}`, html, place)
      return true
    }
    if (gone && [`@${place}`, `${PUBLISHABLE}${place}`].some(key => known(doc).has(key))) {
      return await writeTaken(cookie, html, (taken) => {
        ASKED.forEach(key => outsideOf(taken).delete(key))
        texts.replace(taken, html)
        remember(taken, `@${place}`, html, place)
      }) || (stored = was, false)
    }
    doc.transact(() => outsideOf(doc).set('applying', true), origin)
    try {
      const elsewhere = await catchUp()
      const written = await writeTaken(cookie, html, (taken) => {
        outsideOf(taken).delete('applying')
        keepReplaced(taken, place, html, elsewhere)
        texts.replace(taken, html)
        remember(taken, `@${place}`, html, place)
      })
      written ? outside(html) : stored = was
      return written
    }
    finally {
      outsideOf(doc).has('applying') && doc.transact(() => outsideOf(doc).delete('applying'), origin)
    }
  }

  async function writeTaken(cookie: string, html: Html, change: (taken: Y.Doc) => void, as = origin) {
    const taken = new Y.Doc()
    Y.applyUpdate(taken, Y.encodeStateAsUpdate(doc))
    const since = Y.encodeStateVector(taken)
    taken.transact(() => change(taken))
    const edit = Y.encodeStateAsUpdate(taken, since)
    try {
      const written = await api.write(cookie, state!.iri, state!.version, { state: encodeUpdate(Y.encodeStateAsUpdate(taken)), htmlHash: texts.hash(html) })
      state = { iri: written['@id'], version: versionOf(written) }
      Y.applyUpdate(doc, edit, as)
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

  async function keepMine(cookie: string, id: string, by: unknown = origin) {
    for (let tries = 0; tries < TRIES; tries++) {
      const replaced = outsideOf(doc).get('replaced') as Replaced | undefined
      if (!replaced || replaced.kept || replaced.id !== id) {
        return false
      }
      if (await writeTaken(cookie, stored!.html, (taken) => {
        texts.replace(taken, replaced.html)
        outsideOf(taken).set('replaced', { ...replaced, kept: true })
      }, by)) {
        return true
      }
      await refresh(cookie)
    }
    throw new Error('Others kept saving first')
  }

  function namedDraft(stateItem: Item | undefined) {
    const named = storedDraft(doc)
    if (named || !stateItem) {
      return named
    }
    const held = new Y.Doc()
    try {
      Y.applyUpdate(held, decodeUpdate(stateItem.state))
      return storedDraft(held)
    }
    finally {
      held.destroy()
    }
  }

  async function heldDraftOr(cookie: string, item: Item, stateItem: Item | undefined): Promise<{ item: Item, gone?: string[] }> {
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
      return { item, gone: named?.htmls }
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
    const replaced = replacedOf(doc)
    const elsewhere = replaced && !replaced.kept ? await catchUp() : []
    const open = !!replaced?.asked.some(window => !replaced.answered?.includes(window) && elsewhere.includes(window))
    const dropped = ASKED.filter(key => outsideOf(doc).has(key) && (key === 'applying' || !open))
    dropped.length && doc.transact(() => dropped.forEach(key => outsideOf(doc).delete(key)), origin)
  }

  async function refresh(cookie: string, loading = false) {
    for (let tries = 0; tries < TRIES; tries++) {
      const { item, gone, stateItem } = await read(cookie)
      stateItem && takeState(stateItem)
      loading && await dropUnanswerable()
      if (await takeResource(cookie, item, stateItem, gone)) {
        return { item, stateItem }
      }
    }
    throw new Error('Others kept saving first')
  }

  async function load(cookie: string) {
    const { item, stateItem } = await refresh(cookie, true)
    if (stateItem) {
      return
    }
    const seeded = new Y.Doc()
    Y.applyUpdate(seeded, texts.seed(item[field]))
    remember(seeded, `@${placeOf(item['@id'], versionOf(item))}`, item[field], placeOf(item['@id'], versionOf(item)))
    try {
      const created = await api.createState(cookie, published, field, { state: encodeUpdate(Y.encodeStateAsUpdate(seeded)), htmlHash: texts.hash(item[field]) })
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

  const claimOf = (html: Html) => `>${placeOf(stored!.iri, stored!.version)} ${texts.hash(html)}`

  async function saveState(cookie: string, html: Html) {
    stored!.html === html || known(doc).has(claimOf(html)) || remember(doc, claimOf(html), html, placeOf(stored!.iri, stored!.version))
    const body = { state: encodeUpdate(Y.encodeStateAsUpdate(doc)), htmlHash: texts.hash(html) }
    const sent = `${body.htmlHash}#${body.state}`
    if (state?.sent === sent) {
      return true
    }
    try {
      const item = state ? await api.write(cookie, state.iri, state.version, body) : await api.createState(cookie, published, field, body)
      state = { iri: item['@id'], version: versionOf(item), sent }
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
      stored = { iri: item['@id'], version: versionOf(item), html: item[field], item }
      remember(doc, `@${placeOf(item['@id'], versionOf(item))}`, item[field], placeOf(item['@id'], versionOf(item)))
      doc.transact(() => {
        outsideOf(doc).set('saved', saving)
        ;(outsideOf(doc).get('replaced') as Replaced | undefined)?.kept && outsideOf(doc).delete('replaced')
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
      if (await saveState(cookie, html) && await saveHtml(cookie, html, saving)) {
        for (let again = 0; again < TRIES && !await saveState(cookie, stored!.html); again++);
        forgetSavedTyping()
        return withoutWriter(stored!.item)
      }
    }
    throw new Error('Others kept saving first')
  }

  function unsaved() {
    forgetSavedTyping()
    if (!stored || !typedHere) {
      return false
    }
    const place = placeOf(stored.iri, stored.version)
    const savedSince = entries(doc).filter(entry => !entry.claim && after(entry.at, place)).map(entry => known(doc).get(entry.key))
    return ![stored.html, ...savedSince].some(html => texts.shows(doc, html))
  }

  function newer() {
    return !!stored && entries(doc).some(entry => !entry.claim && after(entry.at, placeOf(stored!.iri, stored!.version)))
  }

  return { load, save, refresh, newer, keepMine, useTheirs, left, waiting: () => waitsIn(outsideOf(doc)), unsaved, stored: () => stored && withoutWriter(stored.item) }
}
