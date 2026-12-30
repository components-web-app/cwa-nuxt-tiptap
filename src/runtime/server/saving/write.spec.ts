import { describe, expect, test } from 'vitest'
import * as Y from 'yjs'
import { blobs } from '../../../../test/utils/signed-blobs'
import type { Row } from '../text/state-row'
import type { SaveInput, Target } from '../owner/core'
import { buildWrite } from './write'

const P = '/_api/component/html_contents/1'
const D = `${P}-draft-1`
const hash = (html: string | null) => `#${html}`
const ownForm = (html: string | null) => html?.replaceAll('<br />', '<br>')
const texts = { hash, same: (one: string | null, other: string | null) => ownForm(one) === ownForm(other) }
const blob = { gen: 2, lineage: 'l', term: 3, server: 'a', ops: 4 }
const readBack = async () => ({ gone: true }) as const

function input(html: string): SaveInput {
  const doc = new Y.Doc({ gc: false })
  doc.getText('t').insert(0, html)
  return { y: Y.encodeStateAsUpdate(doc), snapshot: Y.encodeSnapshot(Y.snapshot(doc)), html }
}

const row = (iri: string, version: number) => ({ iri: `/_api/_/collaboration_states/${iri.length}`, version }) as Row
const target = (more: Partial<Target>): Target => ({ iri: P, draft: false, publishable: true, version: 5, html: '<p>A</p>', row: row(P, 7), ...more })

describe('the one write a save sends', () => {
  test('to a published version with no draft, the HTML and its state go to it, If-Match on its version, with no state version', () => {
    const { request } = buildWrite({ input: input('<p>B</p>'), target: target({}), field: 'html', blob, blobs, texts, readBack, background: false })

    expect(request).toEqual({ kind: 'write', iri: P, ifMatch: '"5"', background: false, body: { html: '<p>B</p>', collaborationStates: { html: { state: expect.any(String), htmlHash: '#<p>B</p>' } } } })
  })

  test('to a draft, the state goes with the draft\'s own state version', () => {
    const { request } = buildWrite({ input: input('<p>B</p>'), target: target({ iri: D, draft: true, version: 2, row: row(D, 3) }), field: 'html', blob, blobs, texts, readBack, background: true })

    expect([request.iri, request.ifMatch, request.background, (request.body!.collaborationStates as any).html.version]).toEqual([D, '"2"', true, 3])
  })

  test('to a draft with no state yet, the state goes with no version', () => {
    const { request } = buildWrite({ input: input('<p>B</p>'), target: target({ iri: D, draft: true, version: 2, row: undefined }), field: 'html', blob, blobs, texts, readBack, background: false })

    expect('version' in (request.body!.collaborationStates as any).html).toBe(false)
  })

  test('to a version that can\'t be published, the state goes with its own state version', () => {
    const { request } = buildWrite({ input: input('<p>B</p>'), target: target({ publishable: false }), field: 'html', blob, blobs, texts, readBack, background: false })

    expect((request.body!.collaborationStates as any).html.version).toBe(7)
  })

  test('with the HTML unchanged, only the state is written, If-Match on the row', () => {
    const { request } = buildWrite({ input: input('<p>A</p>'), target: target({}), field: 'html', blob, blobs, texts, readBack, background: false })

    expect(request).toEqual({ kind: 'writeRow', iri: P, row: row(P, 7).iri, ifMatch: '"7"', background: false, body: { state: expect.any(String), htmlHash: '#<p>A</p>' } })
  })

  test('with the HTML unchanged and no row, the row is made for the version', () => {
    const { request } = buildWrite({ input: input('<p>A</p>'), target: target({ row: undefined }), field: 'html', blob, blobs, texts, readBack, background: false })

    expect(request).toEqual({ kind: 'createRow', iri: P, background: false, body: { state: expect.any(String), htmlHash: '#<p>A</p>', forVersion: 5 } })
  })

  test.each([['a row', row(P, 7), 'writeRow'], ['no row', undefined, 'createRow']])('with the HTML stored only in another form of the same text and %s, only the state is written', (_, held, kind) => {
    const { request } = buildWrite({ input: input('<p>A<br>B</p>'), target: target({ html: '<p>A<br />B</p>', row: held }), field: 'html', blob, blobs, texts, readBack, background: false })

    expect([request.kind, request.body && 'html' in request.body]).toEqual([kind, false])
  })

  test('the state is the input\'s own, with the room\'s generation and lineage and the owner\'s term, server and op count', () => {
    const given = input('<p>B</p>')
    const { state } = buildWrite({ input: given, target: target({}), field: 'html', blob, blobs, texts, readBack, background: false })

    expect(blobs.decode(state, '#<p>B</p>')).toEqual({ y: given.y, ...blob })
  })
})

describe('the write of a save carrying an op\'s edit the room doesn\'t hold yet (the row rule, L2)', () => {
  test.each([
    ['a published version', target({})],
    ['a draft', target({ iri: D, draft: true, version: 2, row: row(D, 3) })],
  ])('to %s, carries the edited HTML alone, If-Match on its version, leaving its row as it was', (_, to) => {
    const { request } = buildWrite({ input: { ...input('<p>B</p>'), edit: new Uint8Array([1]) }, target: to, field: 'html', blob, blobs, texts, readBack, background: false })

    expect(request).toEqual({ kind: 'write', iri: to.iri, ifMatch: `"${to.version}"`, background: false, body: { html: '<p>B</p>' } })
  })

  test('with its HTML already stored, still writes the HTML alone, never its state as the row', () => {
    const { request } = buildWrite({ input: { ...input('<p>A</p>'), edit: new Uint8Array([1]) }, target: target({}), field: 'html', blob, blobs, texts, readBack, background: false })

    expect(request).toEqual({ kind: 'write', iri: P, ifMatch: '"5"', background: false, body: { html: '<p>A</p>' } })
  })

  test('only a save carrying an op\'s edit is sent again when its outcome is unknown, each read back as it says', () => {
    const typed = buildWrite({ input: input('<p>B</p>'), target: target({}), field: 'html', blob, blobs, texts, readBack, background: false })
    const edited = buildWrite({ input: { ...input('<p>B</p>'), edit: new Uint8Array([1]) }, target: target({}), field: 'html', blob, blobs, texts, readBack, background: false })

    expect([typed.resend, edited.resend, typed.readBack, edited.html]).toEqual([false, true, readBack, '<p>B</p>'])
  })
})
