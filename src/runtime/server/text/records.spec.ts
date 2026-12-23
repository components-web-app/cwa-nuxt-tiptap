import { describe, expect, test } from 'vitest'
import * as Y from 'yjs'
import { adopt, createRecords, decodeState, encodeState, ledgerOf, setLedger } from './records'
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
  kept: [{ iri: '/_api/component/html_contents/1-older', version: 7, html: '<p>Older</p>' }],
}

describe('a shared text\'s saved state', () => {
  test('saved by this version keeps the text apart from the record of saves, and reads both back', () => {
    const state = encodeState(textOf('<p>Saved</p>'), { ...LEDGER, basedOn: 4 })

    const { update, ledger } = decodeState(state)

    expect([Object.keys(JSON.parse(state)), htmlOf(update), ledger]).toEqual([['cwa', 'doc', 'ledger'], { html: '<p>Saved</p>', maps: [] }, LEDGER])
  })

  test('never holds a hold, a question, a saving mark or the windows that typed', () => {
    const doc = textOf('<p>Text</p>')
    const records = createRecords()
    records.getMap('hold').set('one', { reason: 'publishing', until: Date.now() + 30_000 })
    records.getMap('outside').set('replaced', { id: 'l 1', html: '<p>Mine</p>', theirs: 'Theirs', asked: [1] })
    records.getMap('saving').set('server', Date.now() + 30_000)
    records.getMap('typed').set('server', [1])

    const state = encodeState(doc, LEDGER)

    expect([htmlOf(decodeState(state).update), Object.keys(JSON.parse(state).ledger)]).toEqual([{ html: '<p>Text</p>', maps: [] }, ['at', 'claims', 'kept']])
  })
})

describe('the record of saves a server holds', () => {
  test('is replaced by the one read from a newer saved state, and one from an older or the same state changes nothing', () => {
    const records = createRecords()
    setLedger(records, { ...LEDGER, basedOn: 4 }, 'server')
    const newer: Ledger = { at: { iri: LIVE, version: 9, html: '<p>Published</p>' }, claims: [], kept: [] }

    const taken = [adopt(records, { ...newer, at: { ...newer.at!, version: 1 } }, 3, 'server'), adopt(records, { ...newer, at: { ...newer.at!, version: 2 } }, 4, 'server'), adopt(records, newer, 5, 'server')]

    expect([taken, ledgerOf(records)]).toEqual([[false, false, true], { ...newer, basedOn: 5 }])
  })
})
