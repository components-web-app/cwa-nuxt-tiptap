// Keeps a shared text's records on its server apart from the text: which stored version it holds, as a ledger saved beside the text in its state, and turns a state into the text and that ledger and back, reading a state saved before the ledger too.
import * as Y from 'yjs'
import { decodeUpdate, encodeUpdate } from './encoded-update'

type Html = string | null | undefined

export interface Place { iri: string, version: number | undefined, html: Html }
export interface Claim { iri: string, version: number | undefined, hash: string }
export interface Ledger { basedOn?: number, at?: Place, claims: Claim[], kept: Place[] }
export interface Replaced { id: string, html: Html, theirs: string, asked: number[], answered?: number[], until?: number, kept?: boolean }

export const LEGACY_MAPS = ['cwa:stored', 'cwa:outside', 'cwa:hold', 'cwa:taken', 'cwa:saving']
const LEDGER = 'ledger'
const STATE_FORM = 2

export const emptyLedger = (): Ledger => ({ claims: [], kept: [] })

export function createRecords() {
  return new Y.Doc()
}

export function outsideOf(records: Y.Doc) {
  return records.getMap<unknown>('outside')
}

export function waitsIn(records: Y.Doc) {
  const replaced = outsideOf(records).get('replaced') as Replaced | undefined
  return !!outsideOf(records).get('applying') || (!!replaced && !replaced.kept)
}

export function ledgerOf(records: Y.Doc): Ledger {
  return (records.getMap<Ledger>(LEDGER).get(LEDGER)) ?? emptyLedger()
}

export function setLedger(records: Y.Doc, ledger: Ledger, origin: unknown) {
  records.transact(() => records.getMap<Ledger>(LEDGER).set(LEDGER, ledger), origin)
}

export function adopt(records: Y.Doc, ledger: Ledger, basedOn: number | undefined, origin: unknown) {
  const held = ledgerOf(records).basedOn
  if (held !== undefined && (basedOn === undefined || basedOn <= held)) {
    return false
  }
  setLedger(records, { ...ledger, basedOn }, origin)
  return true
}

export function clearLegacy(doc: Y.Doc, origin?: unknown) {
  const found = LEGACY_MAPS.filter(name => doc.share.has(name) && doc.getMap(name).size)
  found.length && doc.transact(() => found.forEach(name => doc.getMap(name).forEach((_, key, map) => map.delete(key))), origin)
}

export function contentOf(doc: Y.Doc) {
  if (!LEGACY_MAPS.some(name => doc.share.has(name) && doc.getMap(name).size)) {
    return Y.encodeStateAsUpdate(doc)
  }
  const scratch = new Y.Doc()
  try {
    Y.applyUpdate(scratch, Y.encodeStateAsUpdate(doc))
    clearLegacy(scratch)
    return Y.encodeStateAsUpdate(scratch)
  }
  finally {
    scratch.destroy()
  }
}

export function encodeState(doc: Y.Doc, { at, claims, kept }: Ledger) {
  return JSON.stringify({ cwa: STATE_FORM, doc: encodeUpdate(contentOf(doc)), ledger: { at, claims, kept } })
}

function legacyLedger(doc: Y.Doc, published: string): Ledger {
  const places = [...doc.getMap<string>('cwa:stored').entries()].map(([key, html]) => {
    const [place, hash] = key[0] === '>' ? [key.slice(1, key.lastIndexOf(' ')), key.slice(key.lastIndexOf(' ') + 1)] : [key.slice(1), undefined]
    const at = place.lastIndexOf(' ')
    const iri = place.slice(0, at)
    return { kind: key[0], iri: iri === 'l' ? published : iri, version: Number(place.slice(at + 1)), html, hash }
  })
  const newest = <T extends { iri: string, version: number }>(found: T[]) => found.filter(place => !found.some(other => other.iri === place.iri && other.version > place.version))
  const stored = places.filter(({ kind }) => kind === '@')
  const live = stored.filter(({ iri }) => iri === published)
  const at = (live.length ? live : stored).sort((a, b) => b.version - a.version)[0]
  return {
    at: at && { iri: at.iri, version: at.version, html: at.html },
    claims: places.filter(({ kind }) => kind === '>').map(({ iri, version, hash }) => ({ iri, version, hash: hash! })),
    kept: newest(places.filter(({ kind, iri }) => kind === '^' && iri !== published)).map(({ iri, version, html }) => ({ iri, version, html })),
  }
}

export function decodeState(text: string, published: string): { update: Uint8Array, ledger: Ledger } {
  if (text.startsWith('{')) {
    const { doc, ledger } = JSON.parse(text) as { doc: string, ledger: Ledger }
    return { update: decodeUpdate(doc), ledger: { at: ledger.at, claims: ledger.claims ?? [], kept: ledger.kept ?? [] } }
  }
  const scratch = new Y.Doc()
  try {
    Y.applyUpdate(scratch, decodeUpdate(text))
    const ledger = legacyLedger(scratch, published)
    clearLegacy(scratch)
    return { update: Y.encodeStateAsUpdate(scratch), ledger }
  }
  finally {
    scratch.destroy()
  }
}
