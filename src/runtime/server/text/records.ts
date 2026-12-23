// Keeps a shared text's records on its server apart from the text, in a doc no window holds: the ledger of the stored version, saved beside the text in its state, the holds, the question a change from outside asks, the saving marks and the windows that typed; reads them as a window's view, and turns a state into the text and its ledger and back.
import * as Y from 'yjs'
import { decodeUpdate, encodeUpdate } from './encoded-update'
import type { HoldReason, RecordsView } from '../../co-editing/records'

type Html = string | null | undefined

export interface Place { iri: string, version: number | undefined, html: Html }
export interface Claim { iri: string, version: number | undefined, hash: string }
export interface Ledger { basedOn?: number, at?: Place, claims: Claim[], kept: Place[] }
export interface Replaced { id: string, html: Html, theirs: string, asked: number[], answered?: number[], until?: number, kept?: boolean }

export interface Hold { reason: HoldReason, until: number, flushed?: true }

const KEPT = { source: 'local', kept: 'ledger' }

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

export const holdsOf = (records: Y.Doc) => records.getMap<Hold>('hold')
export const savingOf = (records: Y.Doc) => records.getMap<number>('saving')
export const typedOf = (records: Y.Doc) => records.getMap<number[]>('typed')

export function viewOf(records: Y.Doc, published: string, now = Date.now()): RecordsView {
  const held = [...holdsOf(records).values()].filter(({ until }) => until > now).sort((a, b) => b.until - a.until)[0]
  const replaced = outsideOf(records).get('replaced') as Replaced | undefined
  const { at } = ledgerOf(records)
  return {
    ...held && { held: { reason: held.reason, until: held.until } },
    waits: waitsIn(records),
    ...replaced && !replaced.kept && { question: { id: replaced.id, theirs: replaced.theirs, asked: replaced.asked, ...replaced.answered && { answered: replaced.answered } } },
    ...at && at.iri !== published && { draft: { iri: at.iri, htmls: [at.html ?? ''] } },
    ...at && { stored: `${at.iri} ${at.version}` },
    typed: [...new Set([...typedOf(records).values()].flat())],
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

export function encodeState(doc: Y.Doc, { at, claims, kept }: Ledger) {
  return JSON.stringify({ cwa: STATE_FORM, doc: encodeUpdate(Y.encodeStateAsUpdate(doc)), ledger: { at, claims, kept } })
}

export function decodeState(text: string): { update: Uint8Array, ledger: Ledger } {
  const { doc, ledger } = JSON.parse(text) as { doc: string, ledger: Ledger }
  return { update: decodeUpdate(doc), ledger: { at: ledger.at, claims: ledger.claims ?? [], kept: ledger.kept ?? [] } }
}
