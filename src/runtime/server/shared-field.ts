// Loads one field's shared document from the API and saves it back, taking in what others stored meanwhile.
import * as Y from 'yjs'
import type { Texts } from './text'
import { numberFrom } from './text'
import { decodeUpdate, encodeUpdate } from '../co-editing/shared-text'

type Html = string | null | undefined
interface Item { '@id': string, '_metadata'?: { version?: number, lastWrite?: { userId?: string } }, [field: string]: any }

export interface FieldApi {
  resource: (cookie: string, iri: string) => Promise<Item>
  write: (cookie: string, iri: string, version: number | undefined, body: Record<string, unknown>) => Promise<Item>
  state: (cookie: string, iri: string, field: string) => Promise<Item | undefined>
  createState: (cookie: string, iri: string, field: string, body: Record<string, unknown>) => Promise<Item>
}

const RECENT = 16
const RECORD_MAX = 255
const TAKEN = 'cwa:taken'
const TRIES = 8

export function statusOf(error: unknown) {
  return (error as { status?: number, response?: { status?: number } })?.response?.status ?? (error as { status?: number })?.status
}

function newest(saves: string[]) {
  return [...new Set(saves.filter(Boolean))].sort((a, b) => Number(b.split('@')[1]) - Number(a.split('@')[1])).slice(0, RECENT)
}

function versionOf(item: Item) {
  return item._metadata?.version
}

function idOf(iri: string) {
  return numberFrom(iri).toString(36)
}

function atOf(iri: string, version: number | undefined) {
  return `${idOf(iri)}@${version}`
}

function record(hashes: string[], at: string) {
  const kept = [...hashes]
  while (kept.length && `${kept.join()}|${at}`.length > RECORD_MAX) {
    kept.pop()
  }
  return `${kept.join()}|${at}`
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
  const taken = doc.getMap<string>(TAKEN)
  let stored: { iri: string, version: number | undefined, html: Html, item: Item } | undefined
  let state: { iri: string, version: number | undefined, sent?: string } | undefined
  // Each HTML the shared document tried to save, as its hash and the version it was to replace.
  let recent: string[] = []

  function takeState(item: Item) {
    state = { iri: item['@id'], version: versionOf(item) }
    const [hashes = '', at = ''] = String(item.htmlHash ?? '').split('|')
    recent = newest([...recent, ...hashes.split(',')])
    Y.applyUpdate(doc, decodeUpdate(item.state), origin)
    return { update: decodeUpdate(item.state), saves: recent.map(save => save.split('@')), at }
  }

  type Known = ReturnType<typeof takeState>

  function isShared(html: Html, item: Item, { saves }: Known) {
    const hash = texts.hash(html)
    const isLive = item['@id'] === published
    return saves.some(([saved, base, iri]) => saved === hash && (iri === idOf(item['@id']) ? Number(base) + 1 === versionOf(item) : isLive && !!iri))
  }

  function takeResource(item: Item, known?: Known) {
    const html: Html = item[field]
    const at = atOf(item['@id'], versionOf(item))
    const same = stored && stored.html === html
    stored = { iri: item['@id'], version: versionOf(item), html, item }
    if (same || !known || at === known.at || taken.get(TAKEN) === at || isShared(html, item, known)) {
      return
    }
    const then = new Y.Doc()
    Y.applyUpdate(then, known.update)
    if (!texts.shows(then, html)) {
      outside()
      doc.transact(() => {
        Y.applyUpdate(doc, texts.edit(known.update, html), origin)
        taken.set(TAKEN, at)
      }, origin)
    }
    then.destroy()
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
    const { item, stateItem } = await read(cookie)
    takeResource(item, stateItem && takeState(stateItem))
    return { item, stateItem }
  }

  async function load(cookie: string) {
    const { item, stateItem } = await refresh(cookie)
    if (stateItem) {
      return
    }
    const update = texts.seed(item[field])
    try {
      takeState(await api.createState(cookie, published, field, { state: encodeUpdate(update), htmlHash: record([`${texts.hash(item[field])}@0@${idOf(item['@id'])}`], atOf(item['@id'], versionOf(item))) }))
    }
    catch (error) {
      if (statusOf(error) !== 422 || asInvalid(error)) {
        throw error
      }
      await refresh(cookie)
    }
  }

  async function saveState(cookie: string, html: Html) {
    const save = `${texts.hash(html)}@${stored!.version}@${idOf(stored!.iri)}`
    const hashes = newest([save, ...recent])
    const body = { state: encodeUpdate(Y.encodeStateAsUpdate(doc)), htmlHash: record(hashes, atOf(stored!.iri, stored!.version)) }
    const sent = `${body.htmlHash}#${body.state}`
    if (state?.sent === sent) {
      return true
    }
    try {
      const item = state ? await api.write(cookie, state.iri, state.version, body) : await api.createState(cookie, published, field, body)
      state = { iri: item['@id'], version: versionOf(item), sent }
      recent = hashes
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
        return withoutWriter(stored!.item)
      }
    }
    throw new Error('Others kept saving first')
  }

  return { load, save, refresh }
}
