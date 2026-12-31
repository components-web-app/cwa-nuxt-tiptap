import { describe, expect, test } from 'vitest'
import * as Y from 'yjs'
import { decodeMessage } from '../../co-editing/protocol'
import { ownChanges } from '../../co-editing/own-changes'
import { createOwnerSite, LIVE, SITE } from '../../../../test/utils/owner-site'
import { answersLocks } from '../../../../test/utils/owner-ops'
import type { Call, OwnerSite, Window } from '../../../../test/utils/owner-site'
import { connectionOf, connectionOrigin, REDIS } from '../../../../test/utils/fake-rooms'
import { acceptedIfWhole } from '../text/update-guard'
import { personKey } from '../access/access'
import { createTypists } from './unsaved'
import { DEBOUNCE_MS } from '../owner/autosave'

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

const savedAs = (cookie: string) => ({ url, request }: Call) => !url.includes('/_/collaboration_states') && request.method === 'PATCH' && request.headers.cookie === cookie

describe('a typist the API could not confirm', () => {
  test('has their unsaved typing taken out of the text, keeping everyone else\'s, and is closed to join again', async () => {
    const { site, alice, bob } = await ready()
    bob.type('unsure')
    alice.type('good')
    await site.advance(100)

    bob.unconfirmed()
    await site.advance(10_000)

    expect([site.stored()?.includes('unsure'), site.stored()?.includes('good'), site.projected(), bob.closed, site.texts.toHtml(alice.roomDoc())?.includes('unsure')]).toEqual([false, true, site.stored(), 'closed', false])
  })

  test('joins again once the API answers, every copy of the text ending alike without their taken-out words, which their window finds removed in the doc it is greeted on', async () => {
    const { site, alice, bob } = await ready()
    const own = ownChanges(bob.doc, origin => origin !== null)
    bob.type('unsure')
    alice.type('good')
    await site.advance(100)
    bob.unconfirmed()
    await site.advance(10_000)

    const back = answersLocks(await site.open('b', 'bob', { ids: [bob.doc.clientID] }))
    back.send({ type: 'hello' })
    await site.advance(1000)
    const hello = back.inbox.find(message => message.type === 'hello')
    const copies = [alice.html(), back.html(), site.texts.toHtml(alice.roomDoc()), site.texts.toHtml(back.roomDoc()), site.projected()]

    expect([new Set(copies).size, copies[0]?.includes('good'), copies[0]?.includes('unsure'), bob.text().includes('unsure'), !!hello, own.removedIn(back.doc)]).toEqual([1, true, false, true, true, true])
  })

  test.each([
    ['their access could not be checked', (bob: Window) => bob.unconfirmed(), 'Someone\'s access couldn\'t be checked'],
    ['they were refused', (bob: Window) => bob.refuse(), 'Edit access removed'],
  ])('has the others told why someone\'s typing came out, here as %s', async (_, takeOut, notice) => {
    const { site, alice, bob } = await ready()
    const notices: (string | undefined)[] = []
    const answer = alice.heard!
    alice.heard = (message) => {
      message.type === 'unlock' && notices.push(message.notice)
      answer(message)
    }
    bob.type('unsure')
    await site.advance(100)

    takeOut(bob)
    await site.advance(10_000)

    expect(notices).toEqual([notice])
  })
})

describe('a refused typist', () => {
  test('a refused typist\'s relay tells the owner `refused(conn, clientIds, undo, seen)`', async () => {
    const { site, bob, heard } = await ready()
    bob.type('bad')
    await site.advance(100)
    bob.refuse()
    await site.advance(100)

    expect(heard.filter(({ type }) => type === 'refused').map(({ undo, seen, change, ...rest }) => [rest, undo.length > 0, seen.length > 0, change.length > 0])).toEqual([[{ type: 'refused', term: 0, server: 'b', conn: bob.id, room: bob.room, clientIds: [bob.doc.clientID], copies: [], why: 'refused' }, true, true, true]])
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

const takeOuts: [string, (window: Window) => void, string][] = [
  ['closed as unconfirmed', window => window.unconfirmed(), 'unconfirmed'],
  ['refused', window => window.refuse(), 'refused'],
]

async function closedWhileSaving(takeOut: (window: Window) => void, answer: { delay: number, status?: number }, after = '') {
  const { site, alice, bob, heard } = await ready()
  site.fault(savedAs('bob'), answer)
  bob.type('kept')
  await site.advance(DEBOUNCE_MS + 100)
  const out = site.calls.some(call => savedAs('bob')(call) && !call.response)
  after && bob.type(after)
  await site.advance(100)

  takeOut(bob)
  await site.advance(5000)
  const room = site.texts.toHtml(alice.roomDoc())
  await site.advance(25_000)
  alice.type('later')
  await site.advance(10_000)
  return { site, out, room, refused: heard.filter(({ type, conn }) => type === 'refused' && conn === bob.id).map(({ why }) => why) }
}

describe('a window closed while a save as it is out', () => {
  test.each(takeOuts)('%s, keeps the words that save stored in the room and in every later save, with nothing sent to take out', async (_, takeOut) => {
    const { site, out, room, refused } = await closedWhileSaving(takeOut, { delay: 3000 })

    expect([out, room, refused, site.stored(), site.projected()]).toEqual([true, '<p>alpha beta gamma kept</p>', [], '<p>alpha beta gamma kept later</p>', '<p>alpha beta gamma kept later</p>'])
  })

  test.each(takeOuts)('%s, has what it typed after that save went out taken out as soon as the save is stored, never saved under someone else\'s cookie', async (_, takeOut, why) => {
    const { site, out, room, refused } = await closedWhileSaving(takeOut, { delay: 3000 }, 'more')

    expect([out, room, refused, site.stored(), site.projected()]).toEqual([true, '<p>alpha beta gamma kept</p>', [why], '<p>alpha beta gamma kept later</p>', '<p>alpha beta gamma kept later</p>'])
  })

  test.each([
    ...takeOuts.map(([how, takeOut, why]) => [how, 'a server error', takeOut, 503, why] as const),
    ...takeOuts.map(([how, takeOut, why]) => [how, 'no answer in time', takeOut, 0, why] as const),
    ...takeOuts.map(([how, takeOut]) => [how, 'a refusal', takeOut, 403, 'refused'] as const),
  ])('%s, has its words taken out as soon as that save meets %s', async (_, _answer, takeOut, status, why) => {
    const { site, out, room, refused } = await closedWhileSaving(takeOut, { delay: 3000, status })

    expect([out, room, refused, site.stored(), site.projected()]).toEqual([true, '<p>alpha beta gamma</p>', [why], '<p>alpha beta gamma later</p>', '<p>alpha beta gamma later</p>'])
  })
})

function lagging() {
  const room = new Y.Doc({ gc: false })
  const claims: string[] = []
  const typists = createTypists({ connectionOf, claim: conn => claims.push(conn) })
  typists.watch('bob', { room: 'room', doc: room, ids: new Set() })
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
  const credit = () => {
    const { seq, credit, erased } = typists.creditOf('bob')!
    const { sv, ds } = Y.decodeSnapshot(credit)
    return { seq, sv: [...sv], ds: [...ds.clients].map(([client, items]) => [client, items.map(({ clock, len }) => [clock, len])]), erased: [...Y.decodeSnapshot(erased).ds.clients].map(([client, items]) => [client, items.map(({ clock, len }) => [clock, len])]) }
  }
  const takenOut = () => {
    const { clientIds, undo } = typists.refuse('bob')
    const copy = person(99, room)
    Y.applyUpdate(copy, undo)
    return [clientIds, copy.getText('t').toString()]
  }
  return { room, typists, person, bob, early, bobSends, takenOut, credit, claims }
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

    expect([room.getText('t').toString(), typists.saved('room', Y.encodeSnapshot(Y.snapshot(bob))), typists.claimed('bob')]).toEqual(['bob', ['bob'], false])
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

describe('a typist\'s credit', () => {
  test('a credit holds the editor IDs the window typed under and what its own transactions took out, with a count that rises at every send', () => {
    const { room, person, bob, early, bobSends, credit } = lagging()
    const carol = person(31)
    carol.getText('t').insert(0, 'carol')
    early(carol, person(0))
    Y.applyUpdate(bob, Y.encodeStateAsUpdate(room))
    bob.getText('t').insert(5, ' bob')
    bob.getText('t').delete(0, 2)
    bobSends()

    expect([credit(), credit().seq]).toEqual([{ seq: 1, sv: [[21, 4]], ds: [[31, [[0, 2]]]], erased: [[31, [[0, 2]]]] }, 2])
  })

  test('a change the update check didn\'t take from a connection is never in its credit', () => {
    const { room, bob, typists, credit } = lagging()
    bob.getText('t').insert(0, 'bob')
    const update = Y.encodeStateAsUpdate(bob)
    Y.applyUpdate(room, update, connectionOrigin('bob', { clients: [], deletes: Y.createDeleteSet(), synced: false }))

    expect([room.getText('t').toString(), credit().sv, typists.claimed('bob')]).toEqual(['bob', [], false])
  })

  test('what a window erased that someone else took out first is what it erased, never what it deleted', () => {
    const { room, person, bob, early, bobSends, credit } = lagging()
    const carol = person(31)
    carol.getText('t').insert(0, 'carol')
    early(carol, person(0))
    Y.applyUpdate(bob, Y.encodeStateAsUpdate(room))
    const alice = person(11, room)
    alice.getText('t').delete(0, 2)
    early(alice, room)
    bob.getText('t').delete(0, 3)
    bobSends()

    expect([credit().ds, credit().erased]).toEqual([[[31, [[2, 1]]]], [[31, [[0, 3]]]]])
  })

  test('a window\'s sync never counts what it already knew was deleted as erased by it', () => {
    const { room, person, bob, early, credit } = lagging()
    const carol = person(31)
    carol.getText('t').insert(0, 'carol')
    carol.getText('t').delete(0, 2)
    early(carol, person(0))
    Y.applyUpdate(bob, Y.encodeStateAsUpdate(room))
    bob.getText('t').insert(0, 'b')
    const update = Y.encodeStateAsUpdate(bob, Y.encodeStateVector(room))
    const accepted = acceptedIfWhole(room, update)!
    Y.applyUpdate(room, update, connectionOrigin('bob', { ...accepted, synced: true }))

    expect([credit().sv, credit().erased]).toEqual([[[21, 1]], []])
  })

  test('a credit sent once a save holds the window\'s words still holds what it erased that the save doesn\'t', () => {
    const { room, person, bob, early, bobSends, typists, credit } = lagging()
    const carol = person(31)
    carol.getText('t').insert(0, 'carol')
    early(carol, person(0))
    Y.applyUpdate(bob, Y.encodeStateAsUpdate(room))
    const before = Y.snapshot(room)
    const alice = person(11, room)
    alice.getText('t').delete(0, 2)
    early(alice, room)
    bob.getText('t').delete(0, 2)
    bob.getText('t').insert(0, 'b')
    bobSends()
    typists.saved('room', Y.encodeSnapshot(Y.createSnapshot(before.ds, Y.decodeStateVector(Y.encodeStateVector(room)))))

    expect([typists.claimed('bob'), credit().sv, credit().erased]).toEqual([false, [], [[31, [[0, 2]]]]])
  })

  test('a window that only erased what someone else took out first still sends its credit, and is no typist for it', () => {
    const { room, person, bob, early, bobSends, typists, credit, claims } = lagging()
    const carol = person(31)
    carol.getText('t').insert(0, 'carol')
    early(carol, person(0))
    Y.applyUpdate(bob, Y.encodeStateAsUpdate(room))
    const alice = person(11, room)
    alice.getText('t').delete(0, 2)
    early(alice, room)
    bob.getText('t').delete(0, 2)
    bobSends()

    expect([claims, typists.claimed('bob'), credit().erased]).toEqual([['bob'], false, [[31, [[0, 2]]]]])
  })

  test('a save that holds what a window that typed nothing erased clears it from the window\'s credit', () => {
    const { room, person, bob, early, bobSends, typists, credit } = lagging()
    const carol = person(31)
    carol.getText('t').insert(0, 'carol')
    early(carol, person(0))
    Y.applyUpdate(bob, Y.encodeStateAsUpdate(room))
    const alice = person(11, room)
    alice.getText('t').delete(0, 2)
    early(alice, room)
    bob.getText('t').delete(0, 2)
    bobSends()
    typists.saved('room', Y.encodeSnapshot(Y.snapshot(room)))

    expect(credit().erased).toEqual([])
  })

  test('a refused typist\'s take-out names which item each word it puts back copies, and its own change', () => {
    const { room, person, bob, early, bobSends, typists } = lagging()
    const carol = person(31)
    carol.getText('t').insert(0, 'carol')
    early(carol, person(0))
    Y.applyUpdate(bob, Y.encodeStateAsUpdate(room))
    bob.getText('t').delete(1, 2)
    bob.getText('t').insert(0, 'b')
    bobSends()
    const { undo, copies, change } = typists.refuse('bob')
    const copy = person(99, room)
    Y.applyUpdate(copy, undo)
    const [client, clock, len, copyClient, copyClock] = copies
    const taken = Y.decodeSnapshot(change)

    expect([copy.getText('t').toString(), [client, clock, len], Y.getItem(copy.store, Y.createID(copyClient!, copyClock!)).content.getContent(), [...taken.sv.keys()], Y.isDeleted(taken.ds, Y.createID(21, 0))]).toEqual(['carol', [31, 1, 2], ['a', 'r'], [copyClient], true])
  })
})

describe('a connection that dropped and came back', () => {
  async function droppedUnsaved({ based = true, keptBy = true } = {}) {
    const { site, alice, bob } = await ready()
    keptBy && await site.open('b', 'carol')
    if (based) {
      alice.type('first')
      await site.advance(5000)
    }
    const failing = { on: true }
    site.fault(call => failing.on && savedAs('bob')(call), 503, 100)
    bob.type('mine')
    await site.advance(100)
    bob.close()
    await site.advance(500)
    failing.on = false
    const heard = heardOn(site)
    const back = await bob.reconnect()
    await site.advance(0)
    const credited = () => heard.filter(({ type, conn }) => type === 'typed' && conn === back.id).map(({ credit }) => [...Y.decodeSnapshot(credit).sv.keys()])
    return { site, bob, back, credited }
  }

  test('a rejoined connection is claimed at once for its words in the room under its verified unsaved IDs, past the room\'s last base', async () => {
    const { bob, credited } = await droppedUnsaved()

    expect(credited()[0]).toEqual([bob.doc.clientID])
  })

  test('a rejoined connection on a server that knows no save of its room yet is claimed at its hello', async () => {
    const { site, bob, back, credited } = await droppedUnsaved({ based: false, keptBy: false })
    const before = credited()

    back.send({ type: 'hello' })
    await site.advance(100)

    expect([before, credited()[0]]).toEqual([[], [bob.doc.clientID]])
  })

  test('a rejoined connection\'s words a save already covered are never claimed as unsaved', async () => {
    const { site, alice, bob } = await ready()
    await site.open('b', 'carol')
    bob.type('mine')
    await site.advance(5000)
    bob.close()
    await site.advance(100)
    const heard = heardOn(site)

    const back = await bob.reconnect()
    back.send({ type: 'hello' })
    await site.advance(100)
    alice.type('later')
    await site.advance(5000)

    expect([heard.filter(({ type, conn }) => type === 'typed' && conn === back.id), site.stored()]).toEqual([[], '<p>alpha beta gamma mine later</p>'])
  })

  test('a rejoined connection leaving saves its words from before the rejoin as them', async () => {
    const { site, back } = await droppedUnsaved()

    back.close()
    await site.advance(5000)
    const failed = site.writes().findIndex(({ response }) => response?.status === 503)

    expect([site.stored(), site.writes().slice(failed + 1).filter(({ url }) => !url.includes('/_/collaboration_states')).map(({ request }) => request.headers.cookie)]).toEqual(['<p>alpha beta gamma first mine</p>', ['bob']])
  })

  test('a refusal after a rejoin takes out the words the window typed before it rejoined, too', async () => {
    const { site, back } = await droppedUnsaved()
    back.type('again')
    await site.advance(100)

    back.refuse()
    await site.advance(10_000)

    expect([site.stored(), site.projected()]).toEqual(['<p>alpha beta gamma first</p>', '<p>alpha beta gamma first</p>'])
  })

  test('a refusal after a rejoin never puts back the window\'s words from before it that it erased since', async () => {
    const { site, back } = await droppedUnsaved()
    back.erase(2)
    await site.advance(100)

    back.refuse()
    await site.advance(10_000)

    expect([site.stored(), site.projected()]).toEqual(['<p>alpha beta gamma first</p>', '<p>alpha beta gamma first</p>'])
  })

  test('a refusal after a rejoin keeps the words the window typed before it rejoined once a save holds them', async () => {
    const { site, back } = await droppedUnsaved()
    await site.advance(5000)
    const saved = site.stored()

    back.refuse()
    await site.advance(10_000)

    expect([saved, site.stored(), site.projected()]).toEqual(['<p>alpha beta gamma first mine</p>', '<p>alpha beta gamma first mine</p>', '<p>alpha beta gamma first mine</p>'])
  })

  test.each([
    ['past the last save its relay knew of', false, 'a'],
    ['past a save its relay heard of since', true, 'ab'],
  ])('a refusal after a rejoin takes out the window\'s words from before it %s, and no others', (_, heardSince, kept) => {
    const room = new Y.Doc({ gc: false })
    const window = new Y.Doc({ gc: false })
    window.clientID = 21
    const typed = (words: string) => {
      window.getText('t').insert(window.getText('t').length, words)
      return Y.encodeSnapshot(Y.snapshot(window))
    }
    const base = typed('a')
    const later = typed('b')
    typed('c')
    Y.applyUpdate(room, Y.encodeStateAsUpdate(window), REDIS)
    const typists = createTypists({ connectionOf, claim: () => {} })
    typists.watch('back', { room: 'room', doc: room, ids: new Set([21]) }, base)
    heardSince && typists.saved('room', later)
    const copy = new Y.Doc({ gc: false })
    Y.applyUpdate(copy, Y.encodeStateAsUpdate(room))
    Y.applyUpdate(copy, typists.refuse('back').undo)

    expect(copy.getText('t').toString()).toBe(kept)
  })

  test('a refusal after a rejoin keeps the window\'s words from before it that a base heard since holds, and names none of their IDs', () => {
    const room = new Y.Doc({ gc: false })
    const window = new Y.Doc({ gc: false })
    window.clientID = 21
    window.getText('t').insert(0, 'a')
    const older = Y.encodeSnapshot(Y.snapshot(window))
    window.getText('t').insert(1, 'b')
    const newer = Y.encodeSnapshot(Y.snapshot(window))
    Y.applyUpdate(room, Y.encodeStateAsUpdate(window), REDIS)
    const typists = createTypists({ connectionOf, claim: () => {} })
    typists.watch('back', { room: 'room', doc: room, ids: new Set([21]) }, older)
    typists.based('room', newer)
    const { clientIds, undo } = typists.refuse('back')
    const copy = new Y.Doc({ gc: false })
    Y.applyUpdate(copy, Y.encodeStateAsUpdate(room))
    undo.length && Y.applyUpdate(copy, undo)

    expect([clientIds, copy.getText('t').toString()]).toEqual([[], 'ab'])
  })

  test('a refusal after a rejoin takes out the window\'s words from before it, though the window sent words under the same ID before the last save was heard', () => {
    const room = new Y.Doc({ gc: false })
    const window = new Y.Doc({ gc: false })
    window.clientID = 21
    window.getText('t').insert(0, 'a')
    const base = Y.encodeSnapshot(Y.snapshot(window))
    window.getText('t').insert(1, 'b')
    Y.applyUpdate(room, Y.encodeStateAsUpdate(window), REDIS)
    const typists = createTypists({ connectionOf, claim: () => {} })
    typists.watch('back', { room: 'room', doc: room, ids: new Set([21]) })
    const from = Y.encodeStateVector(window)
    window.getText('t').insert(2, 'c')
    const merged = Y.encodeStateAsUpdate(window, from)
    Y.applyUpdate(room, merged, connectionOrigin('back', acceptedIfWhole(room, merged)))
    typists.based('room', base)
    const copy = new Y.Doc({ gc: false })
    Y.applyUpdate(copy, Y.encodeStateAsUpdate(room))
    Y.applyUpdate(copy, typists.refuse('back').undo)

    expect(copy.getText('t').toString()).toBe('a')
  })

  test('a rejoined window whose every word a base heard since holds is no longer claimed, leaves nothing to save, and claims again with nothing', () => {
    const room = new Y.Doc({ gc: false })
    const window = new Y.Doc({ gc: false })
    window.clientID = 21
    window.getText('t').insert(0, 'a')
    Y.applyUpdate(room, Y.encodeStateAsUpdate(window), REDIS)
    const claims: string[] = []
    const typists = createTypists({ connectionOf, claim: conn => claims.push(conn) })
    typists.watch('back', { room: 'room', doc: room, ids: new Set([21]) }, Y.encodeSnapshot(Y.emptySnapshot))
    const before = typists.claimed('back')
    typists.based('room', Y.encodeSnapshot(Y.snapshot(window)))
    const { credit } = typists.creditOf('back')!

    expect([before, typists.claimed('back'), typists.leaving('back'), claims, Y.decodeSnapshot(credit).sv.size]).toEqual([true, false, undefined, ['back', 'back'], 0])
  })

  test('a refusal after a rejoin takes out nothing a base heard since holds, the words typed since the rejoin included', () => {
    const room = new Y.Doc({ gc: false })
    const window = new Y.Doc({ gc: false })
    window.clientID = 21
    window.getText('t').insert(0, 'a')
    const older = Y.encodeSnapshot(Y.emptySnapshot)
    Y.applyUpdate(room, Y.encodeStateAsUpdate(window), REDIS)
    const typists = createTypists({ connectionOf, claim: () => {} })
    typists.watch('back', { room: 'room', doc: room, ids: new Set([21]) }, older)
    const from = Y.encodeStateVector(window)
    window.getText('t').insert(1, 'b')
    const typed = Y.encodeStateAsUpdate(window, from)
    Y.applyUpdate(room, typed, connectionOrigin('back', acceptedIfWhole(room, typed)))
    typists.based('room', Y.encodeSnapshot(Y.snapshot(window)))
    const { clientIds, undo } = typists.refuse('back')
    const copy = new Y.Doc({ gc: false })
    Y.applyUpdate(copy, Y.encodeStateAsUpdate(room))
    undo.length && Y.applyUpdate(copy, undo)

    expect([clientIds, copy.getText('t').toString()]).toEqual([[], 'ab'])
  })

  test('a refusal after a rejoin takes out only the words typed since the rejoin that a base heard since doesn\'t hold', () => {
    const room = new Y.Doc({ gc: false })
    const window = new Y.Doc({ gc: false })
    window.clientID = 21
    window.getText('t').insert(0, 'a')
    Y.applyUpdate(room, Y.encodeStateAsUpdate(window), REDIS)
    const typists = createTypists({ connectionOf, claim: () => {} })
    typists.watch('back', { room: 'room', doc: room, ids: new Set([21]) }, Y.encodeSnapshot(Y.emptySnapshot))
    const typed = (words: string) => {
      const from = Y.encodeStateVector(window)
      window.getText('t').insert(window.getText('t').length, words)
      const update = Y.encodeStateAsUpdate(window, from)
      Y.applyUpdate(room, update, connectionOrigin('back', acceptedIfWhole(room, update)))
    }
    typed('b')
    const base = Y.encodeSnapshot(Y.snapshot(window))
    typed('c')
    typists.based('room', base)
    const copy = new Y.Doc({ gc: false })
    Y.applyUpdate(copy, Y.encodeStateAsUpdate(room))
    Y.applyUpdate(copy, typists.refuse('back').undo)

    expect(copy.getText('t').toString()).toBe('ab')
  })
})
