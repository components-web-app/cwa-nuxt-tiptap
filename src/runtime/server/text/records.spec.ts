import { describe, expect, test } from 'vitest'
import * as Y from 'yjs'
import { adopt, createRecords, decodeEntry, encodeEntry, encodeRow, ledgerOf, readRow, setLedger } from './records'
import type { Ledger } from './records'
import { createTexts } from './text'

const LIVE = '/_api/component/html_contents/1'
const DRAFT = '/_api/component/html_contents/1-draft'
const texts = createTexts([])

function textOf(html: string) {
  const doc = new Y.Doc()
  Y.applyUpdate(doc, texts.seed(html))
  return doc
}

function htmlOf(update: Uint8Array) {
  const doc = new Y.Doc()
  Y.applyUpdate(doc, update)
  return { html: texts.toHtml(doc), maps: [...doc.share.keys()].filter(name => name.startsWith('cwa:')) }
}

const LEDGER: Ledger = {
  at: { iri: DRAFT, version: 3, html: '<p>Saved</p>' },
  claims: [{ iri: DRAFT, version: 3, hash: texts.hash('<p>Saved, then typed</p>') }],
}

describe('a shared text\'s saved state', () => {
  test('saved by this version keeps the text apart from the record of saves, and reads both back', () => {
    const entry = encodeEntry(Y.encodeStateAsUpdate(textOf('<p>Saved</p>')), { ...LEDGER, basedOn: 4 })

    const { update, ledger } = decodeEntry(entry)

    expect([Object.keys(entry), htmlOf(update), ledger]).toEqual([['doc', 'ledger'], { html: '<p>Saved</p>', maps: [] }, LEDGER])
  })

  test('never holds a hold, a question, a saving mark or the windows that typed', () => {
    const doc = textOf('<p>Text</p>')
    const records = createRecords()
    records.getMap('hold').set('one', { reason: 'publishing', until: Date.now() + 30_000 })
    records.getMap('outside').set('replaced', { id: `${LIVE} 1`, html: '<p>Mine</p>', theirs: 'Theirs', asked: [1] })
    records.getMap('saving').set('server', Date.now() + 30_000)
    records.getMap('typed').set('server', [1])

    const entry = encodeEntry(Y.encodeStateAsUpdate(doc), LEDGER)

    expect([htmlOf(decodeEntry(entry).update), Object.keys(entry.ledger)]).toEqual([{ html: '<p>Text</p>', maps: [] }, ['at', 'claims']])
  })

  test('keeps each version\'s entry under its own IRI in the one row, and reads every entry back as written', () => {
    const live = encodeEntry(Y.encodeStateAsUpdate(textOf('<p>Live</p>')), { at: { iri: LIVE, version: 2, html: '<p>Live</p>' }, claims: [] })
    const draft = encodeEntry(Y.encodeStateAsUpdate(textOf('<p>Saved</p>')), LEDGER)

    const row = readRow(encodeRow({ [LIVE]: live, [DRAFT]: draft }))

    expect([JSON.parse(encodeRow({})).cwa, Object.keys(row), htmlOf(decodeEntry(row[LIVE]!).update).html, decodeEntry(row[DRAFT]!).ledger]).toEqual([3, [LIVE, DRAFT], '<p>Live</p>', LEDGER])
  })

  test('reads a row of no state, or of an earlier form, as holding no entry', () => {
    expect([readRow(undefined), readRow(JSON.stringify({ cwa: 2, doc: 'AAA=', ledger: { claims: [] } }))]).toEqual([{}, {}])
  })

  test('keeps the typing whose HTML is on its way apart from the text whose HTML landed, and reads it back', () => {
    const landed = textOf('<p>Saved</p>')
    const typed = new Y.Doc()
    Y.applyUpdate(typed, Y.encodeStateAsUpdate(landed))
    texts.replace(typed, '<p>Saved, then typed</p>')

    const { update, pending } = decodeEntry(encodeEntry(Y.encodeStateAsUpdate(typed), LEDGER, Y.encodeStateAsUpdate(landed)))

    expect([htmlOf(update).html, htmlOf(Y.mergeUpdates([update, pending!])).html]).toEqual(['<p>Saved</p>', '<p>Saved, then typed</p>'])
  })
})

describe('the record of saves a server holds', () => {
  test('is replaced by the one read from a newer saved state, and one from an older or the same state changes nothing', () => {
    const records = createRecords()
    setLedger(records, { ...LEDGER, basedOn: 4 }, 'server')
    const newer: Ledger = { at: { iri: LIVE, version: 9, html: '<p>Published</p>' }, claims: [] }

    const taken = [adopt(records, { ...newer, at: { ...newer.at!, version: 1 } }, 3, 'server'), adopt(records, { ...newer, at: { ...newer.at!, version: 2 } }, 4, 'server'), adopt(records, newer, 5, 'server')]

    expect([taken, ledgerOf(records)]).toEqual([[false, false, true], { ...newer, basedOn: 5 }])
  })
})
