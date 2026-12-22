// Loads one field's shared document from the API and saves it back, taking in what others stored meanwhile.
import * as Y from 'yjs'
import type { Texts } from './text'
import { decodeUpdate, encodeUpdate } from '../co-editing/shared-text'

type Html = string | null | undefined
interface Item { '@id': string, '_metadata'?: { version?: number, lastWrite?: { userId?: string } }, [field: string]: any }

export interface FieldApi {
  resource: (cookie: string, iri: string) => Promise<Item>
  write: (cookie: string, iri: string, version: number | undefined, body: Record<string, unknown>) => Promise<Item>
  state: (cookie: string, iri: string, field: string) => Promise<Item | undefined>
  createState: (cookie: string, iri: string, field: string, body: Record<string, unknown>) => Promise<Item>
}

const RECORD_MAX = 255
const TRIES = 8
const STORED = 'cwa:stored'

export function statusOf(error: unknown) {
  return (error as { status?: number, response?: { status?: number } })?.response?.status ?? (error as { status?: number })?.status
}

function versionOf(item: Item) {
  return item._metadata?.version
}

function record(saves: string[]) {
  const kept = [...new Set(saves.filter(Boolean))]
  while (kept.length > 1 && kept.join().length > RECORD_MAX) {
    kept.pop()
  }
  return kept.join()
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

export function createSharedField(doc: Y.Doc, published: string, field: string, api: FieldApi, texts: Texts, origin: unknown, { refused = () => {}, outside = () => {} }: { refused?: (status: number) => void, outside?: () => void } = {}) {
  let stored: { iri: string, version: number | undefined, html: Html, item: Item } | undefined
  let state: { iri: string, version: number | undefined, sent?: string } | undefined
  // Each HTML the shared text saved or took in, newest first, as its hash and the version it was to replace.
  let saves: string[] = []

  const placeOf = (iri: string, version: number | undefined) => `${iri === published ? 'l' : 'd'}${version}`
  const saveOf = (html: Html, iri: string, version: number | undefined) => `${texts.hash(html)}@${placeOf(iri, version)}`

  function follows(item: Item, place: string | undefined, next = false) {
    const [kind, base, version] = [place?.[0], Number(place?.slice(1)), versionOf(item) ?? 0]
    if (kind === placeOf(item['@id'], 0)[0]) {
      return next ? base + 1 === version : base < version
    }
    return !!kind && (item['@id'] === published || version === 1)
  }

  function isOwn(html: Html, item: Item) {
    return saves.some(save => save.split('@')[0] === texts.hash(html) && follows(item, save.split('@')[1], true))
  }

  function takeState(item: Item) {
    state = { iri: item['@id'], version: versionOf(item) }
    saves = [...new Set([...String(item.htmlHash ?? '').split(','), ...saves].filter(Boolean))]
    Y.applyUpdate(doc, decodeUpdate(item.state), origin)
  }

  function remember(target: Y.Doc, item: Item) {
    const known = target.getMap<string>(STORED)
    const [place, html] = [placeOf(item['@id'], versionOf(item)), item[field] ?? '']
    if (known.get(place) !== html) {
      target.transact(() => {
        [...known.keys()].filter(other => other[0] !== place[0] || Number(other.slice(1)) < Number(place.slice(1))).forEach(other => known.delete(other))
        known.set(place, html)
      }, origin)
    }
  }

  function replacedBy(item: Item, stateItem: Item) {
    const known = doc.getMap<string>(STORED)
    const [base] = [...known.keys()].filter(place => follows(item, place)).sort((one, other) => Number(one[0] === placeOf(item['@id'], 0)[0]) - Number(other[0] === placeOf(item['@id'], 0)[0]) || Number(other.slice(1)) - Number(one.slice(1)))
    if (base) {
      return known.get(base)
    }
    const then = new Y.Doc()
    Y.applyUpdate(then, decodeUpdate(stateItem.state))
    const html = texts.toHtml(then)
    then.destroy()
    return html
  }

  async function takeResource(cookie: string, item: Item, stateItem: Item | undefined) {
    const html: Html = item[field]
    const before = stored
    stored = { iri: item['@id'], version: versionOf(item), html, item }
    if (!stateItem || isOwn(html, item) || doc.getMap(STORED).get(placeOf(item['@id'], versionOf(item))) === (html ?? '') || texts.shows(doc, html)) {
      return true
    }
    const taken = new Y.Doc()
    Y.applyUpdate(taken, Y.encodeStateAsUpdate(doc))
    const since = Y.encodeStateVector(taken)
    Y.applyUpdate(taken, texts.outside(doc, replacedBy(item, stateItem), html))
    remember(taken, item)
    const edit = Y.encodeStateAsUpdate(taken, since)
    const took = saveOf(html, item['@id'], (versionOf(item) ?? 0) - 1)
    try {
      const written = await api.write(cookie, state!.iri, state!.version, { state: encodeUpdate(Y.encodeStateAsUpdate(taken)), htmlHash: record([took, ...saves]) })
      state = { iri: written['@id'], version: versionOf(written) }
      saves = [took, ...saves]
      outside()
      Y.applyUpdate(doc, edit, origin)
      return true
    }
    catch (error) {
      if (![404, 412].includes(statusOf(error)!)) {
        throw error
      }
      stored = before
      return false
    }
    finally {
      taken.destroy()
    }
  }

  async function read(cookie: string) {
    for (let tries = 0; ; tries++) {
      const before = await api.state(cookie, published, field)
      const item = await api.resource(cookie, published)
      const after = await api.state(cookie, published, field)
      if ((before && versionOf(before)) === (after && versionOf(after)) || tries === TRIES) {
        return { item, stateItem: after }
      }
    }
  }

  async function refresh(cookie: string) {
    for (let tries = 0; tries < TRIES; tries++) {
      const { item, stateItem } = await read(cookie)
      stateItem && takeState(stateItem)
      if (await takeResource(cookie, item, stateItem)) {
        return { item, stateItem }
      }
    }
    throw new Error('Others kept saving first')
  }

  async function load(cookie: string) {
    const { item, stateItem } = await refresh(cookie)
    if (stateItem) {
      return
    }
    const seeded = new Y.Doc()
    Y.applyUpdate(seeded, texts.seed(item[field]))
    remember(seeded, item)
    try {
      const created = await api.createState(cookie, published, field, { state: encodeUpdate(Y.encodeStateAsUpdate(seeded)), htmlHash: record([saveOf(item[field], item['@id'], (versionOf(item) ?? 0) - 1)]) })
      takeState(created)
    }
    catch (error) {
      if (statusOf(error) !== 422 || asInvalid(error)) {
        throw error
      }
      await refresh(cookie)
    }
    finally {
      seeded.destroy()
    }
  }

  async function saveState(cookie: string, html: Html) {
    const save = saveOf(html, stored!.iri, stored!.version)
    const body = { state: encodeUpdate(Y.encodeStateAsUpdate(doc)), htmlHash: record([save, ...saves]) }
    const sent = `${body.htmlHash}#${body.state}`
    if (state?.sent === sent) {
      return true
    }
    try {
      const item = state ? await api.write(cookie, state.iri, state.version, body) : await api.createState(cookie, published, field, body)
      state = { iri: item['@id'], version: versionOf(item), sent }
      saves = [save, ...saves]
      return true
    }
    catch (error) {
      if (![404, 412, 422].includes(statusOf(error)!) || asInvalid(error)) {
        throw error
      }
      refused(statusOf(error)!)
      state = undefined
      const item = await api.state(cookie, published, field)
      item && takeState(item)
      return false
    }
  }

  async function saveHtml(cookie: string, html: Html) {
    if (stored!.html === html) {
      return true
    }
    try {
      const item = await api.write(cookie, stored!.iri, stored!.version, { [field]: html })
      stored = { iri: item['@id'], version: versionOf(item), html: item[field], item }
      remember(doc, item)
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
      if (await saveState(cookie, html) && await saveHtml(cookie, html)) {
        await saveState(cookie, html)
        return withoutWriter(stored!.item)
      }
    }
    throw new Error('Others kept saving first')
  }

  return { load, save, refresh }
}
