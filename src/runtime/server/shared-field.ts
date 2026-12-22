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

const TRIES = 8
const STORED = 'cwa:stored'

export function statusOf(error: unknown) {
  return (error as { status?: number, response?: { status?: number } })?.response?.status ?? (error as { status?: number })?.status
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

export function createSharedField(doc: Y.Doc, published: string, field: string, api: FieldApi, texts: Texts, origin: unknown, { refused = () => {}, outside = () => {} }: { refused?: (status: number) => void, outside?: () => void } = {}) {
  let stored: { iri: string, version: number | undefined, html: Html, item: Item } | undefined
  let state: { iri: string, version: number | undefined, sent?: string } | undefined

  const placeOf = (iri: string, version: number | undefined) => `${iri === published ? 'l' : iri} ${version}`
  const known = (target: Y.Doc) => target.getMap<string>(STORED)
  const entries = (target: Y.Doc) => [...known(target).keys()].map((key) => {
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
    const replaces = (entry: ReturnType<typeof entries>[number]) => key[0] === '>' ? entry.claim && kindOf(entry.at) === kindOf(from) && numberOf(entry.at) < numberOf(from) : after(from, entry.at)
    target.transact(() => {
      entries(target).filter(replaces).forEach(entry => known(target).delete(entry.key))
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

  function replacedBy(place: string, stateItem: Item) {
    const rank = (entry: ReturnType<typeof entries>[number]) => [Number(kindOf(entry.at) === kindOf(place)), numberOf(entry.at)]
    const [base] = entries(doc)
      .filter(entry => !entry.claim && after(place, entry.at))
      .sort((one, other) => rank(other)[0]! - rank(one)[0]! || rank(other)[1]! - rank(one)[1]! || one.key.localeCompare(other.key))
    if (base) {
      return known(doc).get(base.key)
    }
    const then = new Y.Doc()
    Y.applyUpdate(then, decodeUpdate(stateItem.state))
    const html = texts.toHtml(then)
    then.destroy()
    return html
  }

  async function takeResource(cookie: string, item: Item, stateItem: Item | undefined) {
    const [html, place]: [Html, string] = [item[field], placeOf(item['@id'], versionOf(item))]
    const was = stored
    stored = { iri: item['@id'], version: versionOf(item), html, item }
    if (!stateItem || isKnown(place, html)) {
      return true
    }
    const base = replacedBy(place, stateItem)
    if (texts.shows(doc, html) || texts.hash(base) === texts.hash(html)) {
      return true
    }
    const taken = new Y.Doc()
    Y.applyUpdate(taken, Y.encodeStateAsUpdate(doc))
    const since = Y.encodeStateVector(taken)
    Y.applyUpdate(taken, texts.outside(doc, base, html))
    remember(taken, `@${place}`, html, place)
    const edit = Y.encodeStateAsUpdate(taken, since)
    try {
      const written = await api.write(cookie, state!.iri, state!.version, { state: encodeUpdate(Y.encodeStateAsUpdate(taken)), htmlHash: texts.hash(html) })
      state = { iri: written['@id'], version: versionOf(written) }
      outside()
      Y.applyUpdate(doc, edit, origin)
      return true
    }
    catch (error) {
      if (![404, 412].includes(statusOf(error)!)) {
        throw error
      }
      stored = was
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
    remember(seeded, `@${placeOf(item['@id'], versionOf(item))}`, item[field], placeOf(item['@id'], versionOf(item)))
    try {
      const created = await api.createState(cookie, published, field, { state: encodeUpdate(Y.encodeStateAsUpdate(seeded)), htmlHash: texts.hash(item[field]) })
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
      remember(doc, `@${placeOf(item['@id'], versionOf(item))}`, item[field], placeOf(item['@id'], versionOf(item)))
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
        for (let again = 0; again < TRIES && !await saveState(cookie, stored!.html); again++);
        return withoutWriter(stored!.item)
      }
    }
    throw new Error('Others kept saving first')
  }

  return { load, save, refresh }
}
