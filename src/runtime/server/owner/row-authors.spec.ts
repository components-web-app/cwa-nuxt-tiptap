import { describe, expect, test } from 'vitest'
import * as Y from 'yjs'
import { createFakeRedis } from '../../../../test/utils/fake-redis'
import { createOwnerSite, LIVE, rowFor, typeInto } from '../../../../test/utils/owner-site'
import type { OwnerSite } from '../../../../test/utils/owner-site'
import { answersLocks, publish, runOp } from '../../../../test/utils/owner-ops'
import { blobs } from '../../../../test/utils/signed-blobs'
import { createTexts } from '../text/text'
import type { Authors } from '../text/state-blob'
import { createAuthors, SERVER_USER } from '../access/authors'
import { seedClientId } from '../text/y-document'
import { roomName } from '../../co-editing/room-name'
import { COMPACT_BYTES } from './compaction'
import type { Redis } from './ports'
import { namesOf } from './names'
import { newIn, rowAuthors } from './row-authors'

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

describe('the owners a text\'s owner knows', () => {
  test('owners Redis lost come back from those the server knows, at the next state read', async () => {
    const { redis, at } = world()
    const owners = rowAuthors({ redis, text: TEXT, known: new Map() })
    await at(2).claim([11], ANN)
    await owners(2).of(typedBy(11))
    await redis.hdel(namesOf(TEXT).authors(2), '11')
    await at(2).claim([11], BEN)

    expect([await owners(2).of(typedBy(11)), await at(2).owner(11)]).toEqual([{ users: [ANN], ids: [[11, 0]] }, ANN])
  })

  test('the owners the server knows, read, put back or kept for the servers, go back into Redis when it is asked', async () => {
    const { redis, at } = world()
    const owners = rowAuthors({ redis, text: TEXT, known: new Map() })
    await at(2).claim([11], ANN)
    await owners(2).of(typedBy(11))
    await owners(2).restore({ users: [BEN], ids: [[12, 0]] }, typedBy(12))
    await owners(2).reserve([13])
    await owners(1).reserve([14])
    await redis.hdel(namesOf(TEXT).authors(2), '11', '12', '13')

    await owners(2).again()

    expect([await at(2).owner(11), await at(2).owner(12), await at(2).owner(13), await at(2).owner(14)]).toEqual([ANN, BEN, SERVER_USER, null])
  })
})

test('the editor IDs new to a room are those an update writes under that the room holds nothing of', () => {
  const room = new Y.Doc()
  Y.applyUpdate(room, typedBy(11, 12))

  expect(newIn(room, typedBy(11, 13, 14)).sort()).toEqual([13, 14])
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

    const owned = new Map([[alice.doc.clientID, ALICE], [seedClientId('<p>Start</p>'), SERVER_USER]])
    const ids = [...owned.keys()].sort((one, other) => one - other)
    const users = [...new Set(ids.map(id => owned.get(id)!))]

    expect([site.stored(), site.storedState(LIVE)?.authors]).toEqual(['<p>Start more</p>', { users, ids: ids.map(id => [id, users.indexOf(owned.get(id)!)]) }])
  })

  test('a text built from its HTML names its seed\'s editor ID as the servers\', in its row and in Redis', async () => {
    const site = await createOwnerSite({ live: { html: '<p>From the HTML</p>', version: 2 } })
    await site.open('a', 'alice')
    await site.advance(1000)
    const seed = seedClientId('<p>From the HTML</p>')

    expect([site.storedState()?.authors, await ownersAt(site).owner(seed)]).toEqual([{ users: [SERVER_USER], ids: [[seed, 0]] }, SERVER_USER])
  })

  test('a history compacted from its HTML names only its seed\'s editor ID, as the servers\', for its new generation', async () => {
    const doc = new Y.Doc({ gc: false })
    doc.clientID = 77
    typeInto(doc, 'Start')
    const line = (doc.getXmlFragment('default').get(0) as Y.XmlElement).get(0) as Y.XmlText
    line.insert(5, 'x'.repeat(COMPACT_BYTES))
    line.delete(5, COMPACT_BYTES)
    const htmlHash = texts.hash('<p>Start</p>')
    const site = await createOwnerSite({ state: { state: blobs.encode({ y: Y.encodeStateAsUpdate(doc), gen: 0, lineage: 'l-1', term: 1, server: 'old', ops: 0, authors: { users: [ALICE], ids: [[77, 0]] } }, htmlHash), htmlHash, version: 3, forVersion: 1 } })
    await site.redis.client('test').set(namesOf(site.text).compact, 'compact')
    await site.open('a', 'alice')
    await site.advance(1000)
    const seed = seedClientId('<p>Start</p>')

    expect([site.storedState()?.gen, site.storedState()?.authors, await ownersAt(site, 1).owner(77), await ownersAt(site, 1).owner(seed)]).toEqual([1, { users: [SERVER_USER], ids: [[seed, 0]] }, null, SERVER_USER])
  })

  test('the editor IDs of the owner\'s edits and of a refusal\'s undo are kept for the servers, and the owner\'s edits for an outside change and a Keep mine reach windows on both servers', async () => {
    const site = await createOwnerSite({ live: { html: '<p>Start</p>', version: 1 } })
    const alice = answersLocks(await site.open('a', 'alice'))
    await site.advance(1000)
    const bob = answersLocks(await site.open('b', 'bob'))
    const carol = answersLocks(await site.open('b', 'carol'))
    await site.advance(1000)
    carol.erase(3)
    carol.refuse()
    await site.advance(5000)
    site.api.live = { html: '<p>Outside</p>', version: site.api.live.version + 1 }
    bob.send({ type: 'refresh' })
    await site.advance(5000)
    const outside = [alice.html(), bob.html()]
    const mine = new Y.Doc()
    Y.applyUpdate(mine, Y.encodeStateAsUpdate(bob.doc))
    typeInto(mine, 'kept')
    bob.send({ type: 'start', opId: 'keep-1', op: { kind: 'keep', room: roomName({ site: site.text.site, iri: LIVE, field: 'html', gen: 0 }), update: Y.encodeStateAsUpdate(mine), seen: Y.encodeSnapshot(Y.snapshot(bob.doc)) } })
    await site.advance(5000)
    const room = site.owner('a')!.room()!.doc
    const windows = new Set([alice.doc.clientID, bob.doc.clientID, carol.doc.clientID, mine.clientID])
    const servers = [...Y.decodeStateVector(Y.encodeStateVector(room)).keys()].filter(client => !windows.has(client))

    expect([outside, alice.html(), bob.html(), servers.length, await Promise.all(servers.map(client => ownersAt(site).owner(client)))]).toEqual([['<p>Outside</p>', '<p>Outside</p>'], '<p>Outside kept</p>', '<p>Outside kept</p>', 4, [SERVER_USER, SERVER_USER, SERVER_USER, SERVER_USER]])
  })

  test('the owner puts the owners it knows back in Redis when asked, as once Redis is back', async () => {
    const site = await createOwnerSite({ state: rowOwned(77, { users: [ALICE], ids: [[77, 0]] }) })
    await site.open('a', 'bob')
    await site.advance(1000)
    await site.redis.client('test').hdel(namesOf(site.text).authors(0), '77')

    await site.owner('a')!.reseed()

    expect(await ownersAt(site).owner(77)).toBe(ALICE)
  })
})
