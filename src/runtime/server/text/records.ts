// Keeps a shared text's records on its server apart from the text, in a doc no window holds: the ledger of the stored version and the mark of the last change from outside, saved beside the text in its state, and the question a change from outside asks; reads them with what each server is doing as a window's view, and turns a state into the text whose HTML landed, the typing whose HTML is on its way, and its ledger, and back.
import * as Y from 'yjs'
import { decodeUpdate, encodeUpdate } from './encoded-update'
import { statesOf } from './server-state'
import type { ServerStates } from './server-state'
import type { RecordsView } from '../../co-editing/records'

type Html = string | null | undefined

export interface Place { iri: string, version: number | undefined, html: Html }
export interface Claim { iri: string, version: number | undefined, hash: string }
export interface Mark { id: string, seen: string, edit: string, theirs: string, until: number }
export interface Ledger { basedOn?: number, at?: Place, claims: Claim[], kept: Place[], outside?: Mark }
export interface Group { html: Html, asked: number[], kept?: boolean }
export interface Replaced { id: string, by: number, htmls: Group[], theirs: string, asked: number[], answered?: number[], until?: number, kept?: boolean }

const KEPT = { source: 'local', kept: 'ledger' }

export const LEDGER = 'ledger'
const STATE_FORM = 2

export const emptyLedger = (): Ledger => ({ claims: [], kept: [] })

export function createRecords() {
  return new Y.Doc()
}

export function outsideOf(records: Y.Doc) {
  return records.getMap<unknown>('outside')
}

export function waitsIn(records: Y.Doc, states: ServerStates) {
  const replaced = outsideOf(records).get('replaced') as Replaced | undefined
  return statesOf(states).some(({ applying }) => applying) || (!!replaced && !replaced.kept)
}

export function viewOf(records: Y.Doc, states: ServerStates, published: string): RecordsView {
  const all = statesOf(states)
  const held = all.flatMap(({ holds }) => Object.values(holds)).sort((a, b) => b.until - a.until)[0]
  const replaced = outsideOf(records).get('replaced') as Replaced | undefined
  const { at } = ledgerOf(records)
  return {
    ...held && { held: { reason: held.reason, until: held.until } },
    waits: waitsIn(records, states),
    ...replaced && !replaced.kept && { question: { id: replaced.id, theirs: replaced.theirs, asked: replaced.asked, ...replaced.answered && { answered: replaced.answered } } },
    ...at && at.iri !== published && { draft: { iri: at.iri, htmls: [at.html ?? ''] } },
    ...at && { stored: `${at.iri} ${at.version}` },
    typed: [...new Set(all.flatMap(({ typed }) => typed))],
  }
}

export function ledgerOf(records: Y.Doc): Ledger {
  return (records.getMap<Ledger>(LEDGER).get(LEDGER)) ?? emptyLedger()
}

export function setLedger(records: Y.Doc, ledger: Ledger, origin: unknown) {
  records.transact(() => records.getMap<Ledger>(LEDGER).set(LEDGER, ledger), origin)
}

export function keepNewestLedger(records: Y.Doc, linked: unknown) {
  const ledgers = records.getMap<Ledger>(LEDGER)
  const keep = (event: Y.YMapEvent<Ledger>, transaction: Y.Transaction) => {
    const before = event.changes.keys.get(LEDGER)?.oldValue as Ledger | undefined
    const now = ledgerOf(records)
    transaction.origin === linked && before?.basedOn !== undefined && (now.basedOn === undefined || now.basedOn < before.basedOn) && setLedger(records, before, KEPT)
  }
  ledgers.observe(keep)
  return () => ledgers.unobserve(keep)
}

export function adopt(records: Y.Doc, ledger: Ledger, basedOn: number | undefined, origin: unknown) {
  const held = ledgerOf(records).basedOn
  if (held !== undefined && (basedOn === undefined || basedOn <= held)) {
    return false
  }
  setLedger(records, { ...ledger, basedOn }, origin)
  return true
}

export function encodeState(doc: Y.Doc, { at, claims, kept, outside }: Ledger, landed?: Uint8Array) {
  const pending = landed && Y.encodeStateAsUpdate(doc, Y.encodeStateVectorFromUpdate(landed))
  return JSON.stringify({ cwa: STATE_FORM, doc: encodeUpdate(landed ?? Y.encodeStateAsUpdate(doc)), ...pending && { pending: encodeUpdate(pending) }, ledger: { at, claims, kept, ...outside && { outside } } })
}

export function decodeState(text: string): { update: Uint8Array, pending?: Uint8Array, ledger: Ledger } {
  const { doc, pending, ledger } = JSON.parse(text) as { doc: string, pending?: string, ledger: Ledger }
  return { update: decodeUpdate(doc), ...pending !== undefined && { pending: decodeUpdate(pending) }, ledger: { at: ledger.at, claims: ledger.claims ?? [], kept: ledger.kept ?? [], ...ledger.outside && { outside: ledger.outside } } }
}
