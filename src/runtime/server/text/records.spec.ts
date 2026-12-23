import { describe, expect, test } from 'vitest'
import * as Y from 'yjs'
import { adopt, createRecords, decodeState, encodeState, LEGACY_MAPS, ledgerOf, setLedger } from './records'
import type { Ledger } from './records'
import { createTexts } from './text'
import { encodeUpdate } from './encoded-update'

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
  return { html: texts.toHtml(doc), maps: LEGACY_MAPS.filter(name => doc.share.has(name) && doc.getMap(name).size) }
}

const LEDGER: Ledger = {
  at: { iri: DRAFT, version: 3, html: '<p>Saved</p>' },
  claims: [{ iri: DRAFT, version: 3, hash: texts.hash('<p>Saved, then typed</p>') }],
  kept: [{ iri: '/_api/component/html_contents/1-older', version: 7, html: '<p>Older</p>' }],
}

describe('a shared text\'s saved state', () => {
  test('saved by this version keeps the text apart from the record of saves, and reads both back', () => {
    const state = encodeState(textOf('<p>Saved</p>'), { ...LEDGER, basedOn: 4 })

    const { update, ledger } = decodeState(state, LIVE)

    expect([Object.keys(JSON.parse(state)), htmlOf(update), ledger]).toEqual([['cwa', 'doc', 'ledger'], { html: '<p>Saved</p>', maps: [] }, LEDGER])
  })

  test('saved before this version loads with its text and the version it named, and none of the server\'s old maps', () => {
    const doc = textOf('<p>Typed</p>')
    doc.transact(() => {
      const stored = doc.getMap<string>('cwa:stored')
      stored.set(`@${DRAFT} 2`, '<p>Draft 2</p>')
      stored.set(`@${DRAFT} 3`, '<p>Draft 3</p>')
      stored.set(`>${DRAFT} 3 abc`, '<p>Typed</p>')
      stored.set('^l 5', '<p>Live</p>')
      stored.set('^/_api/component/html_contents/1-older 6', '<p>Older 6</p>')
      doc.getMap('cwa:outside').set('replaced', { id: 'l 5', html: '<p>Mine</p>', theirs: 'Theirs', asked: [1] })
      doc.getMap('cwa:hold').set('one', { reason: 'publishing', until: Date.now() + 30_000 })
      doc.getMap('cwa:taken').set('at', 1)
      doc.getMap('cwa:saving').set('server', Date.now() + 30_000)
    })

    const { update, ledger } = decodeState(encodeUpdate(Y.encodeStateAsUpdate(doc)), LIVE)

    expect([htmlOf(update), ledger]).toEqual([{ html: '<p>Typed</p>', maps: [] }, {
      at: { iri: DRAFT, version: 3, html: '<p>Draft 3</p>' },
      claims: [{ iri: DRAFT, version: 3, hash: 'abc' }],
      kept: [{ iri: '/_api/component/html_contents/1-older', version: 6, html: '<p>Older 6</p>' }],
    }])
  })

  test('saved before this version at the live version names the live version', () => {
    const doc = textOf('<p>Live</p>')
    doc.transact(() => {
      doc.getMap<string>('cwa:stored').set(`@${DRAFT} 9`, '<p>Draft</p>')
      doc.getMap<string>('cwa:stored').set('@l 4', '<p>Live</p>')
    })

    expect(decodeState(encodeUpdate(Y.encodeStateAsUpdate(doc)), LIVE).ledger.at).toEqual({ iri: LIVE, version: 4, html: '<p>Live</p>' })
  })

  test('never holds a hold, a question, a saving mark or the windows that typed, even when they are found in the text', () => {
    const doc = textOf('<p>Text</p>')
    doc.transact(() => LEGACY_MAPS.forEach(name => doc.getMap(name).set('found', 'in the text')))
    const records = createRecords()
    records.getMap('hold').set('one', { reason: 'publishing', until: Date.now() + 30_000 })
    records.getMap('outside').set('replaced', { id: 'l 1', html: '<p>Mine</p>', theirs: 'Theirs', asked: [1] })
    records.getMap('saving').set('server', Date.now() + 30_000)
    records.getMap('typed').set('server', [1])

    const state = encodeState(doc, LEDGER)

    expect([htmlOf(decodeState(state, LIVE).update), Object.keys(JSON.parse(state).ledger)]).toEqual([{ html: '<p>Text</p>', maps: [] }, ['at', 'claims', 'kept']])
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
