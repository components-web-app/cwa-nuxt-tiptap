import { describe, expect, test, vi } from 'vitest'
import * as Y from 'yjs'
import { readRow, readUnread } from './state-row'
import { blobs, encodeBlob, TEST_TEXT } from '../../../../test/utils/signed-blobs'
import { createOwnerSite, typeInto } from '../../../../test/utils/owner-site'
import { createStateBlobs } from './state-blob'

function yOf(word: string) {
  const doc = new Y.Doc()
  typeInto(doc, word)
  return Y.encodeStateAsUpdate(doc)
}

const item = (state: unknown, more: Record<string, unknown> = {}) => ({ '@id': '/_api/_/collaboration_states/4', '@type': 'CollaborationState', 'component': '/_api/component/html_contents/1', 'field': 'html', state, 'htmlHash': 'abc', 'forVersion': 2, '_metadata': { version: 5 }, ...more })

describe('a version\'s state row', () => {
  test('the blob {y, gen, lineage, term, server, ops, authors} round-trips beside htmlHash, version and forVersion', () => {
    const y = yOf('Hello')
    const state = encodeBlob({ y, gen: 3, lineage: 'l-1', term: 9, server: 'a', ops: 4, authors: { users: ['/u/1'], ids: [[7, 0]] } }, 'abc')

    expect(readRow(item(state), blobs)).toEqual({ iri: '/_api/_/collaboration_states/4', version: 5, forVersion: 2, htmlHash: 'abc', state, y, gen: 3, lineage: 'l-1', term: 9, server: 'a', ops: 4, authors: { users: ['/u/1'], ids: [[7, 0]] } })
  })

  test('the row holds no op, so nothing in it can lock a text', () => {
    const state = JSON.stringify({ ...JSON.parse(encodeBlob({ y: yOf('A'), gen: 0, lineage: 'l-1', term: 1, server: 'a', ops: 0 }, 'abc')), op: { kind: 'publish', until: 9e15 } })

    expect(Object.keys(readRow(item(state), blobs)!).sort()).toEqual(['authors', 'forVersion', 'gen', 'htmlHash', 'iri', 'lineage', 'ops', 'server', 'state', 'term', 'version', 'y'])
  })

  test('the state holds no window ids, people or awareness', async () => {
    const site = await createOwnerSite()
    const window = await site.open('a', 'alice')
    window.type('Hello')
    await site.advance(3000)
    const doc = new Y.Doc()
    Y.applyUpdate(doc, site.storedState()!.y)

    expect([Object.keys(JSON.parse(site.api.state!.state)).sort(), [...doc.share.keys()], site.api.state!.state.includes('alice'), site.api.state!.state.includes(window.id)]).toEqual([['authors', 'gen', 'lineage', 'ops', 'server', 'signature', 'term', 'y'], ['default'], false, false])
  })

  test('typing on a draft writes the draft\'s own row, never the live version\'s', async () => {
    const draft = '/_api/component/html_contents/1-draft-1'
    const site = await createOwnerSite({ publishable: true, draft: { iri: draft, html: '<p>Draft</p>', version: 1 } })
    const onDraft = await site.open('a', 'alice', { iri: draft })
    onDraft.type('typed')
    await site.advance(3000)
    const doc = (iri: string) => {
      const made = new Y.Doc()
      Y.applyUpdate(made, site.storedState(iri)!.y)
      return site.texts.toHtml(made)
    }

    expect([doc(draft), site.api.state]).toEqual(['<p>Draft typed</p>', undefined])
  })

  test.each([
    ['no state', null],
    ['an empty state', ''],
    ['state of the earlier form, an entry per version', JSON.stringify({ doc: 'AAA=', ledger: { at: {} } })],
    ['state that is not JSON', '{"y":'],
  ])('a row of %s reads as none', (_name, state) => {
    expect(readRow(item(state), blobs)).toBeUndefined()
  })

  test.each([
    ['signed under another secret', createStateBlobs('another secret, of at least 32 characters').of(TEST_TEXT).encode({ y: yOf('A'), gen: 3, lineage: 'l-1', term: 1, server: 'a', ops: 0, authors: { users: [], ids: [] } }, 'abc'), 3],
    ['of the earlier form', JSON.stringify({ doc: 'AAA=', ledger: { at: {} } }), 0],
    ['that is not JSON', '{"y":', 0],
    ['naming a generation that is text', JSON.stringify({ gen: '3' }), 0],
    ['naming the last safe generation', JSON.stringify({ gen: Number.MAX_SAFE_INTEGER }), 0],
    ['naming a generation of 2^31', JSON.stringify({ gen: 2 ** 31 }), 0],
    ['naming the generation just below 2^31', JSON.stringify({ gen: 2 ** 31 - 1 }), 2 ** 31 - 1],
  ])('a row whose state can\'t be used, %s, is read as where it is and the generation it names, if any', (_name, state, gen) => {
    expect([readRow(item(state), blobs), readUnread(item(state))]).toEqual([undefined, { iri: '/_api/_/collaboration_states/4', version: 5, gen }])
  })

  test('a row with no IRI or version is not read as where a row is', () => {
    expect([readUnread(item('', { '@id': undefined })), readUnread(item('', { _metadata: {} })), readUnread(undefined)]).toEqual([undefined, undefined, undefined])
  })

  test('a row is watched against 8 MB and reported before the API refuses it', async () => {
    const report = vi.fn()
    const log = vi.fn()
    const site = await createOwnerSite({ hooks: () => ({ report, log }) })
    const window = await site.open('a')
    await site.advance(1000)
    const writes = site.writes().length
    window.type('x'.repeat(6_500_000))
    await site.advance(3000)

    const tooLarge = log.mock.calls.filter(([event]) => event === 'tooLarge').map(([, fields]) => fields.size > 8_388_608)

    expect([site.writes().length - writes, report.mock.calls.map(([, message]) => JSON.parse(message)).filter(message => !('saving' in message)), tooLarge]).toEqual([0, [{ failed: 413 }], [true]])
  })
})
