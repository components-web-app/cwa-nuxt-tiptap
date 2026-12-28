import { describe, expect, test } from 'vitest'
import * as Y from 'yjs'
import { decodeMessage } from '../../co-editing/protocol'
import { createOwnerSite, LIVE, SITE } from '../../../../test/utils/owner-site'
import { answersLocks } from '../../../../test/utils/owner-ops'
import type { Call, OwnerSite } from '../../../../test/utils/owner-site'
import { connectionOf, connectionOrigin, REDIS } from '../../../../test/utils/fake-rooms'
import { acceptedIfWhole } from '../text/update-guard'
import { personKey } from '../access/access'
import { createTypists } from './typists'

function heardOn(site: OwnerSite) {
  const heard: Record<string, any>[] = []
  const client = site.redis.client('test:op')
  client.on('message', (_channel, message) => heard.push(decodeMessage('op', message)!))
  client.subscribe(`${SITE}:op:${LIVE}#html`)
  return heard
}

async function ready(servers = ['a', 'b']) {
  const site = await createOwnerSite({ servers, live: { html: '<p>alpha beta gamma</p>', version: 1 } })
  const alice = answersLocks(await site.open('a', 'alice'))
  await site.advance(1000)
  const bob = answersLocks(await site.open('b', 'bob'))
  await site.advance(1000)
  return { site, alice, bob, heard: heardOn(site) }
}

describe('a refused typist', () => {
  test('a refused typist\'s relay tells the owner `refused(conn, clientIds, undo, seen)`', async () => {
    const { site, bob, heard } = await ready()
    bob.type('bad')
    await site.advance(100)
    bob.refuse()
    await site.advance(100)

    expect(heard.filter(({ type }) => type === 'refused').map(({ undo, seen, ...rest }) => [rest, undo.length > 0, seen.length > 0])).toEqual([[{ type: 'refused', term: 0, conn: bob.id, room: bob.room, clientIds: [bob.doc.clientID] }, true, true]])
  })

  test('a refused person\'s unsaved typing is undone with their own UndoManager, keeping everyone else\'s', async () => {
    const { site, alice, bob } = await ready()
    const carol = answersLocks(await site.open('b', 'carol'))
    bob.type('bad')
    alice.type('good')
    carol.type('fine')
    await site.advance(100)
    bob.refuse()
    await site.advance(10_000)

    expect([site.stored()?.includes('bad'), ['good', 'fine'].every(word => site.stored()?.includes(word)), site.projected()]).toEqual([false, true, site.stored()])
  })

  test('undoing a refused typist after an Enter keeps everyone else\'s saved words', async () => {
    const { site, alice, bob } = await ready()
    alice.type('delta')
    await site.advance(3000)
    site.texts.replace(bob.doc, '<p>alpha beta</p><p>gamma delta</p>')
    bob.type('epsilon')
    await site.advance(100)
    bob.refuse()
    await site.advance(5000)

    expect([site.stored(), site.projected()]).toEqual(['<p>alpha beta gamma delta</p>', '<p>alpha beta gamma delta</p>'])
  })

  test('undoing a refused typist brings back what they erased since the last save', async () => {
    const { site, bob } = await ready()
    bob.erase(6)
    await site.advance(100)
    bob.refuse()
    await site.advance(5000)

    expect([site.stored(), site.projected()]).toEqual(['<p>alpha beta gamma</p>', '<p>alpha beta gamma</p>'])
  })

  test('the undo is the server\'s own edit, so nobody reads it as typing', async () => {
    const { site, alice, bob, heard } = await ready()
    alice.type('saved')
    await site.advance(3000)
    bob.type('bad')
    await site.advance(100)
    const from = site.writes().length
    heard.length = 0
    bob.refuse()
    await site.advance(5000)

    expect([heard.filter(({ type }) => type === 'typed'), site.writes().slice(from).map(({ request }) => [request.headers.cookie, request.headers['x-cwa-background']])]).toEqual([[], [['alice', '1']]])
  })

  test('a refused typist\'s words never come back on reopen', async () => {
    const { site, alice, bob } = await ready()
    bob.type('bad')
    await site.advance(100)
    bob.refuse()
    await site.advance(3000)
    alice.close()
    await site.advance(30_000)
    const again = await site.open('b', 'carol')
    await site.advance(3000)

    expect([await site.lease() !== null, again.html(), site.stored()]).toEqual([true, '<p>alpha beta gamma</p>', '<p>alpha beta gamma</p>'])
  })

  test('someone refused as they come back has their words from the window they left taken out, even when the API fails the save as them, and never saved under someone else\'s cookie', async () => {
    const { site, alice, bob } = await ready()
    site.fault(({ url, request }) => !url.includes('/_/collaboration_states') && request.method === 'PATCH' && request.headers.cookie === 'alice', { delay: 5000 })
    alice.type('slow')
    await site.advance(1000)
    bob.type('bad')
    await site.advance(100)
    bob.close()
    await site.advance(100)
    site.fault(({ request }) => request.headers.cookie === 'bob', 503, 100)

    site.server('a').owning.relay.barred(site.text, personKey(SITE, 'bob'))
    await site.advance(10_000)
    alice.type('later')
    await site.advance(10_000)

    expect([site.stored(), site.projected(), site.writes().filter(({ request }) => request.headers.cookie === 'bob').length]).toEqual(['<p>alpha beta gamma slow later</p>', '<p>alpha beta gamma slow later</p>', 0])
  })

  const savedAs = (cookie: string) => ({ url, request }: Call) => !url.includes('/_/collaboration_states') && request.method === 'PATCH' && request.headers.cookie === cookie
  const outAs = (site: OwnerSite, cookie: string) => site.calls.some(call => savedAs(cookie)(call) && !call.response)

  async function refusedWhileSaving(answer: { delay: number, status?: number }) {
    const { site, alice, bob } = await ready()
    site.fault(savedAs('bob'), answer)
    bob.type('bad')
    await site.advance(100)
    bob.close()
    await site.advance(500)
    const out = outAs(site, 'bob')

    site.server('a').owning.relay.barred(site.text, personKey(SITE, 'bob'))
    await site.advance(10_000)
    alice.type('later')
    await site.advance(10_000)
    return { site, out }
  }

  test.each([
    ['a server error', 503],
    ['no answer', 0],
    ['a newer version', 412],
  ])('someone refused while the save as a window they closed is still out, when that save meets %s, has their words taken out, never saved under someone else\'s cookie', async (_, status) => {
    const { site, out } = await refusedWhileSaving({ delay: 3000, status })

    expect([out, site.stored(), site.projected()]).toEqual([true, '<p>alpha beta gamma later</p>', '<p>alpha beta gamma later</p>'])
  })

  test('someone refused while the save as a window they closed is still out keeps the words that save stored', async () => {
    const { site, out } = await refusedWhileSaving({ delay: 3000 })

    expect([out, site.stored(), site.projected()]).toEqual([true, '<p>alpha beta gamma bad later</p>', '<p>alpha beta gamma bad later</p>'])
  })

  test('someone refused while the save as a window they closed is still out after the window\'s leaving grace has their words taken out when that save fails', async () => {
    const { site, alice, bob } = await ready()
    site.fault(savedAs('alice'), { delay: 6000 })
    site.fault(savedAs('bob'), { delay: 6000, status: 503 })
    alice.type('slow')
    await site.advance(1000)
    bob.type('bad')
    await site.advance(100)
    bob.close()
    await site.advance(6000)
    const out = outAs(site, 'bob')

    site.server('a').owning.relay.barred(site.text, personKey(SITE, 'bob'))
    await site.advance(10_000)
    alice.type('later')
    await site.advance(10_000)

    expect([out, site.stored(), site.projected()]).toEqual([true, '<p>alpha beta gamma slow later</p>', '<p>alpha beta gamma slow later</p>'])
  })

  test('a refused typist\'s typing never comes back after a crash', async () => {
    const site = await createOwnerSite({ servers: ['a', 'b'], live: { html: '<p>alpha beta gamma</p>', version: 1 } })
    await site.open('a', 'carol')
    await site.advance(1000)
    await site.open('b', 'alice')
    const bob = await site.open('b', 'bob')
    await site.advance(1000)
    bob.type('bad')
    await site.advance(100)
    bob.refuse()
    await site.crash('a')
    await site.advance(30_000)
    const doc = new Y.Doc()
    Y.applyUpdate(doc, site.storedState()!.y)

    expect([site.owners(), site.projected(), site.stored(), site.texts.toHtml(doc)]).toEqual([['b'], '<p>alpha beta gamma</p>', '<p>alpha beta gamma</p>', '<p>alpha beta gamma</p>'])
  })
})

function lagging() {
  const room = new Y.Doc({ gc: false })
  const typists = createTypists({ connectionOf, claim: () => {} })
  typists.watch('bob', 'room', room)
  const person = (client: number, from?: Y.Doc) => {
    const doc = new Y.Doc({ gc: false })
    doc.clientID = client
    from && Y.applyUpdate(doc, Y.encodeStateAsUpdate(from))
    return doc
  }
  const bob = person(21)
  const since = (doc: Y.Doc, from: Y.Doc) => Y.encodeStateAsUpdate(doc, Y.encodeStateVector(from))
  const early = (doc: Y.Doc, from: Y.Doc) => Y.applyUpdate(room, since(doc, from), REDIS)
  const bobSends = (update = Y.encodeStateAsUpdate(bob, Y.encodeStateVector(room))) => Y.applyUpdate(room, update, connectionOrigin('bob', acceptedIfWhole(room, update)))
  const takenOut = () => {
    const { clientIds, undo } = typists.refuse('bob')
    const copy = person(99, room)
    Y.applyUpdate(copy, undo)
    return [clientIds, copy.getText('t').toString()]
  }
  return { room, typists, person, bob, early, bobSends, takenOut }
}

describe('a typist whose update lets in words that reached the room early', () => {
  test('a refused typist\'s take-out keeps another person\'s words that came in with their typing, and names only their own editor IDs', () => {
    const { room, person, bob, early, bobSends, takenOut } = lagging()
    bob.getText('t').insert(0, 'bob')
    const alice = person(11, bob)
    alice.getText('t').insert(3, ' alice')
    early(alice, bob)
    bobSends()

    expect([room.getText('t').toString(), takenOut()]).toEqual(['bob alice', [[21], ' alice']])
  })

  test('a refused typist\'s take-out never brings back words another person erased, that came in with their typing', () => {
    const { room, person, bob, early, bobSends, takenOut } = lagging()
    bob.getText('t').insert(0, 'bob')
    const carol = person(31, bob)
    carol.getText('t').insert(3, ' carol')
    const alice = person(11, carol)
    alice.getText('t').delete(3, 6)
    early(carol, bob)
    early(alice, carol)
    bobSends()

    expect([room.getText('t').toString(), takenOut()]).toEqual(['bob', [[21], '']])
  })

  test('a refused typist\'s take-out brings back only what they erased, though another person\'s erasing of the next words came in with their typing', () => {
    const { room, person, bob, early, bobSends, takenOut } = lagging()
    const carol = person(31)
    carol.getText('t').insert(0, 'ca')
    early(carol, person(0))
    Y.applyUpdate(bob, Y.encodeStateAsUpdate(carol))
    bob.getText('t').insert(2, 'X')
    Y.applyUpdate(carol, Y.encodeStateAsUpdate(bob))
    const before = Y.encodeStateVector(carol)
    carol.getText('t').insert(3, 'rol')
    const alice = person(11, carol)
    alice.getText('t').delete(3, 3)
    bob.getText('t').delete(0, 2)
    Y.applyUpdate(room, Y.encodeStateAsUpdate(carol, before), REDIS)
    early(alice, carol)
    bobSends()

    expect([room.getText('t').toString(), takenOut()]).toEqual(['X', [[21], 'ca']])
  })

  test('a typist is clear once a save holds their own words, though others\' words and erasing came in with their typing', () => {
    const { room, typists, person, bob, early, bobSends } = lagging()
    bob.getText('t').insert(0, 'bob')
    const carol = person(31, bob)
    carol.getText('t').insert(3, ' carol')
    const alice = person(11, carol)
    alice.getText('t').delete(3, 6)
    early(carol, bob)
    early(alice, carol)
    bobSends()

    expect([room.getText('t').toString(), typists.saved('room', Y.encodeSnapshot(Y.snapshot(bob))), typists.claimed('bob')]).toEqual(['bob', [], false])
  })

  test('a refused typist who sent again words the room holds has their words taken out', () => {
    const { bob, bobSends, takenOut } = lagging()
    bob.getText('t').insert(0, 'bob')
    bobSends()
    bobSends(Y.encodeStateAsUpdate(bob))

    expect(takenOut()).toEqual([[21], ''])
  })

  test('a refused typist\'s take-out comes with a snapshot of the copy it was built on', () => {
    const { room, typists, bob, bobSends } = lagging()
    bob.getText('t').insert(0, 'bob')
    bobSends()
    const { seen } = typists.refuse('bob')

    expect(Y.equalSnapshots(Y.decodeSnapshot(seen), Y.snapshot(room))).toBe(true)
  })
})
