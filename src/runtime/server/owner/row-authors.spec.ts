import { describe, expect, test } from 'vitest'
import * as Y from 'yjs'
import { createFakeRedis } from '../../../../test/utils/fake-redis'
import { createOwnerSite, LIVE, rowFor, typeInto } from '../../../../test/utils/owner-site'
import type { OwnerSite } from '../../../../test/utils/owner-site'
import { answersLocks, publish, runOp } from '../../../../test/utils/owner-ops'
import { blobs } from '../../../../test/utils/signed-blobs'
import { createTexts } from '../text/text'
import type { Authors } from '../text/state-blob'
import { createAuthors } from '../access/authors'
import type { Redis } from './ports'
import { namesOf } from './names'
import { rowAuthors } from './row-authors'

const TEXT = { site: 'site.test', iri: '/_api/component/html_contents/1', field: 'html' }
const ANN = '/_api/_/users/ann'
const BEN = '/_api/_/users/ben'

function typedBy(...clients: number[]) {
  const doc = new Y.Doc()
  clients.forEach((client) => {
    doc.clientID = client
    doc.getText('t').insert(0, `${client} `)
  })
  return Y.encodeStateAsUpdate(doc)
}

function world() {
  const redis = createFakeRedis().client('a') as unknown as Redis
  const at = (gen: number) => createAuthors({ redis, key: namesOf(TEXT).authors(gen) })
  return { redis, at, owners: rowAuthors({ redis, text: TEXT }) }
}

describe('the owners a text\'s row names', () => {
  test('a state\'s owners are the users Redis holds for the IDs it holds, each user named once, leaving out IDs nobody owns', async () => {
    const { at, owners } = world()
    await at(2).claim([11, 13], ANN)
    await at(2).claim([12, 14], BEN)

    expect(await owners(2).of(typedBy(11, 12, 13, 15))).toEqual({ users: [ANN, BEN], ids: [[11, 0], [12, 1], [13, 0]] })
  })

  test('a state\'s owners are read for its own generation alone', async () => {
    const { at, owners } = world()
    await at(1).claim([11], ANN)

    expect(await owners(2).of(typedBy(11))).toEqual({ users: [], ids: [] })
  })

  test('a row\'s owners go back into Redis for its generation, over any claimed, for only the IDs its state holds', async () => {
    const { at, owners } = world()
    await at(3).claim([11], BEN)

    await owners(3).restore({ users: [BEN, ANN], ids: [[11, 1], [12, 0], [99, 0]] }, typedBy(11, 12))

    expect([await at(3).owner(11), await at(3).owner(12), await at(3).owner(99), await at(2).owner(11)]).toEqual([ANN, BEN, null, null])
  })
})

describe('the owners a text\'s owner writes and loads', () => {
  const texts = createTexts([])
  const ALICE = '/_api/_/users/alice'
  const ownersAt = (site: OwnerSite, gen = 0) => createAuthors({ redis: site.redis.client('test') as unknown as Redis, key: namesOf(site.text).authors(gen) })

  function rowOwned(client: number, authors: Authors) {
    const doc = new Y.Doc()
    doc.clientID = client
    typeInto(doc, 'Start')
    const htmlHash = texts.hash(texts.toHtml(doc))
    return { state: blobs.encode({ y: Y.encodeStateAsUpdate(doc), gen: 0, lineage: 'l-1', term: 1, server: 'old', ops: 0, authors }, htmlHash), htmlHash, version: 3 }
  }

  test('a save writes the owners Redis holds for the saved state\'s editor IDs', async () => {
    const site = await createOwnerSite({ state: rowFor(['Start']) })
    const alice = await site.open('a', 'alice')
    await site.advance(1000)
    await ownersAt(site).claim([alice.doc.clientID], ALICE)
    alice.type('more')
    await site.advance(10_000)

    expect([site.stored(), site.storedState()?.authors]).toEqual(['<p>Start more</p>', { users: [ALICE], ids: [[alice.doc.clientID, 0]] }])
  })

  test('a load puts the owners its row names back into Redis for the room\'s generation, for the IDs its state holds', async () => {
    const site = await createOwnerSite({ state: rowOwned(77, { users: [ALICE], ids: [[77, 0], [78, 0]] }) })
    await site.open('a', 'bob')
    await site.advance(1000)

    expect([await ownersAt(site).owner(77), await ownersAt(site).owner(78)]).toEqual([ALICE, null])
  })

  test('Publish writes the live version\'s row with the owners of the room\'s editor IDs', async () => {
    const site = await createOwnerSite({ publishable: true })
    const alice = answersLocks(await site.open('a', 'alice'))
    await site.advance(1000)
    await ownersAt(site).claim([alice.doc.clientID], ALICE)
    alice.type('more')
    await site.advance(10_000)
    await runOp(site, 'a', publish(), () => site.api.publish())

    expect([site.stored(), site.storedState(LIVE)?.authors]).toEqual(['<p>Start more</p>', { users: [ALICE], ids: [[alice.doc.clientID, 0]] }])
  })
})
