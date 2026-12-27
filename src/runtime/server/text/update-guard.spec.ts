import { beforeEach, describe, expect, test, vi } from 'vitest'
import * as Y from 'yjs'
import { authFrame, createGuardedServers, SITE, stepTwoFrame, updateFrame } from '../../../../test/utils/relay-sockets'
import { createAuthors } from '../access/authors'
import type { Authors } from '../access/authors'
import type { Redis } from '../owner/ports'
import { SESSION_CLOSES } from '../hooks/closes'
import { guardUpdates } from './update-guard'

const ANN = 11
const BEN = 21
const MANY = Array.from({ length: 130 }, (_, at) => 1000 + at)

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

async function world(contextOf = (token: string): object => ({ site: SITE, key: token, user: token }), seeded = new Map<number, string>()) {
  let authors: Authors | undefined
  const servers = await createGuardedServers((redis) => {
    authors ??= createAuthors({ redis: redis as unknown as Redis, key: 'authors' })
    return guardUpdates({ authorsOf: () => authors!, seeded: () => seeded })
  }, ['a'], contextOf)
  await authors!.claim([ANN, ANN + 1, ANN + 2, ...MANY], 'ann')
  await authors!.claim([BEN], 'ben')
  const windows = new Map<string, ReturnType<typeof servers.connect>>()
  async function window(user: string, session = user) {
    const made = servers.connect('a')
    await made.send(authFrame(session, user))
    windows.set(session, made)
    return made
  }
  const send = (session: string, ...updates: Uint8Array[]) => windows.get(session)!.send(...updates.map(update => updateFrame(session, update)))
  const room = () => servers.doc('a')!
  return { ...servers, window, send, room, authors: authors!, closes: (session: string) => windows.get(session)!.closes(session) }
}

function docOf(client: number, from?: Y.Doc) {
  const doc = new Y.Doc()
  doc.clientID = client
  from && Y.applyUpdate(doc, Y.encodeStateAsUpdate(from))
  return doc
}

const word = (text: string) => [text.length, ...new TextEncoder().encode(text)]

const since = (doc: Y.Doc, change: (doc: Y.Doc) => void) => {
  const before = Y.encodeStateVector(doc)
  change(doc)
  return Y.encodeStateAsUpdate(doc, before)
}

async function benTyped(text = 'abc') {
  const made = await world()
  await made.window('ann')
  await made.window('ben')
  const ben = docOf(BEN)
  await made.send('ben', since(ben, doc => doc.getText('t').insert(0, text)))
  return { ...made, ben }
}

describe('a window\'s update, before it is applied', () => {
  test('typing under an ID its user owns reaches the room, as an update or a sync step 2', async () => {
    const made = await world()
    const ann = await made.window('ann')
    const doc = docOf(ANN)

    await made.send('ann', since(doc, doc => doc.getText('t').insert(0, 'one ')))
    await ann.send(stepTwoFrame('ann', since(doc, doc => doc.getText('t').insert(4, 'two'))))

    expect([made.text('a'), made.closes('ann')]).toEqual(['one two', []])
  })

  test('typing that follows, splits and deletes other users\' words the room holds reaches it', async () => {
    const made = await benTyped()
    const ann = docOf(ANN, made.room())

    await made.send('ann', since(ann, (doc) => {
      doc.getText('t').insert(1, 'X')
      doc.getText('t').delete(3, 1)
      doc.getText('t').insert(0, '>')
    }))

    expect([made.text('a'), made.closes('ann')]).toEqual(['>aXb', []])
  })

  test('a window whose doc holds nothing new syncs, its empty step 2 taken', async () => {
    const made = await benTyped()
    const ann = await made.window('ann', 'second')

    await ann.send(stepTwoFrame('second', Y.encodeStateAsUpdate(docOf(ANN, made.room()), Y.encodeStateVector(made.room()))))

    expect(made.closes('second')).toEqual([])
  })

  test.each([
    ['nobody owns', 99],
    ['another user owns', BEN],
  ])('one adding items under an ID %s is refused with its own close, never as forbidden, and changes nothing', async (_, client) => {
    const made = await world()
    await made.window('ann')

    await made.send('ann', since(docOf(client), doc => doc.getText('t').insert(0, 'not mine')))

    expect([made.text('a'), made.closes('ann'), SESSION_CLOSES.unapplied.reason]).toEqual(['', [SESSION_CLOSES.unapplied.reason], 'cwa:unapplied'])
  })

  test('a sync step 2 is held to the same rule', async () => {
    const made = await world()
    const ann = await made.window('ann')

    await ann.send(stepTwoFrame('ann', since(docOf(BEN), doc => doc.getText('t').insert(0, 'not mine'))))

    expect([made.text('a'), made.closes('ann')]).toEqual(['', [SESSION_CLOSES.unapplied.reason]])
  })

  test('typing from a connection that is nobody\'s is refused, whatever user it names', async () => {
    const made = await world(() => ({ site: SITE, user: 'ann' }))
    await made.window('ann')

    await made.send('ann', since(docOf(ANN), doc => doc.getText('t').insert(0, 'mine')))

    expect([made.text('a'), made.closes('ann')]).toEqual(['', [SESSION_CLOSES.unapplied.reason]])
  })

  test('one with items under the user\'s own ID and under another\'s is refused whole', async () => {
    const made = await world()
    await made.window('ann')
    const mine = since(docOf(ANN), doc => doc.getText('t').insert(0, 'mine'))
    const theirs = since(docOf(BEN), doc => doc.getText('t').insert(0, 'theirs'))

    await made.send('ann', Y.mergeUpdates([mine, theirs]))

    expect([made.text('a'), made.closes('ann')]).toEqual(['', [SESSION_CLOSES.unapplied.reason]])
  })

  test('an update whose items start past what the room holds of their ID is refused', async () => {
    const made = await world()
    await made.window('ann')
    await made.window('ben')
    const doc = docOf(ANN)
    await made.send('ann', since(doc, doc => doc.getText('t').insert(0, 'abc')))
    doc.getText('t').insert(3, 'd')

    await made.send('ann', since(doc, doc => doc.getText('t').insert(4, 'ghi')))

    expect([made.text('a'), made.room().store.pendingStructs, made.closes('ann')]).toEqual(['abc', null, [SESSION_CLOSES.unapplied.reason]])
  })

  test('an update with a gap inside one ID\'s items is refused', async () => {
    const made = await world()
    await made.window('ann')
    await made.window('ben')
    const doc = docOf(ANN)
    const first = since(doc, doc => doc.getText('t').insert(0, 'abc'))
    doc.getText('t').insert(3, 'd')
    const third = since(doc, doc => doc.getText('t').insert(4, 'ghi'))

    await made.send('ann', Y.mergeUpdates([first, third]))

    expect([made.text('a'), made.room().store.pendingStructs, made.closes('ann')]).toEqual(['', null, [SESSION_CLOSES.unapplied.reason]])
  })

  test('an update naming one ID twice is refused, as the room would keep only the second', async () => {
    const made = await world()
    await made.window('ann')
    await made.window('ben')
    const doc = docOf(ANN)
    const first = since(doc, doc => doc.getText('t').insert(0, 'abc'))
    const second = since(doc, doc => doc.getText('t').insert(3, 'def'))

    await made.send('ann', new Uint8Array([2, ...first.slice(1, -1), ...second.slice(1, -1), 0]))

    expect([made.text('a'), made.room().store.pendingStructs, made.closes('ann')]).toEqual(['', null, [SESSION_CLOSES.unapplied.reason]])
  })

  test.each([
    ['follows', (doc: Y.Doc) => doc.getText('t').insert(10, '!')],
    ['comes before', (doc: Y.Doc) => doc.getText('t').insert(9, '!')],
  ])('an update whose item %s an item the room lacks is refused, and the co-editor\'s own next typing still reaches the room', async (_, insert) => {
    const made = await benTyped()
    const ahead = docOf(BEN, made.room())
    ahead.getText('t').insert(3, 'X')
    const ann = docOf(ANN, ahead)
    await made.send('ann', since(ann, doc => doc.getText('t').insert(0, 'zzzzzz')))

    await made.send('ann', since(ann, insert))
    await made.send('ben', since(made.ben, doc => doc.getText('t').insert(3, 'Y')))

    expect([made.text('a'), made.room().store.pendingStructs, made.closes('ann')]).toEqual(['zzzzzzabcY', null, [SESSION_CLOSES.unapplied.reason]])
  })

  test('an update whose item sits in a type the room lacks is refused', async () => {
    const made = await world()
    await made.window('ann')
    await made.window('ben')
    const ahead = docOf(BEN)
    ahead.getMap('m').set('inner', new Y.Text())
    const ann = docOf(ANN, ahead)

    await made.send('ann', since(ann, doc => (doc.getMap('m').get('inner') as Y.Text).insert(0, 'inside')))

    expect([made.room().store.pendingStructs, made.closes('ann')]).toEqual([null, [SESSION_CLOSES.unapplied.reason]])
  })

  test('an update whose items under the user\'s own IDs wait on each other in a ring is refused', async () => {
    const made = await world()
    await made.window('ann')
    await made.window('ben')

    await made.send('ann', new Uint8Array([2, 2, ANN, 0, 0x84, ANN + 1, 0, ...word('a'), 0x04, 1, ...word('t'), ...word('b'), 1, ANN + 1, 0, 0x84, ANN, 1, ...word('c'), 0]))

    expect([made.text('a'), made.room().store.pendingStructs, made.closes('ann')]).toEqual(['', null, [SESSION_CLOSES.unapplied.reason]])
  })

  test.each([['one later in its own ID\'s run', 1], ['itself', 0]])('an update whose item follows %s is refused', async (_, clock) => {
    const made = await world()
    await made.window('ann')
    await made.window('ben')

    await made.send('ann', new Uint8Array([1, 2, ANN, 0, 0x84, ANN, clock, ...word('a'), 0x04, 1, ...word('t'), ...word('b'), 0]))

    expect([made.text('a'), made.closes('ann')]).toEqual(['', [SESSION_CLOSES.unapplied.reason]])
  })

  test('an update whose items follow the user\'s other IDs\' items in it reaches the room', async () => {
    const made = await world()
    await made.window('ann')
    const first = docOf(ANN)
    first.getText('t').insert(0, 'one ')
    const second = docOf(ANN + 1, first)
    second.getText('t').insert(4, 'two')
    const third = docOf(ANN + 2, second)
    third.getText('t').insert(4, 'and ')

    await made.send('ann', Y.encodeStateAsUpdate(third))

    expect([made.text('a'), made.closes('ann')]).toEqual(['one and two', []])
  })

  test('an update under more than a hundred of the user\'s IDs reaches the room', async () => {
    const made = await world()
    await made.window('ann')
    const updates = MANY.map(client => since(docOf(client), doc => doc.getText('t').insert(0, 'x')))

    await made.send('ann', Y.mergeUpdates(updates))

    expect([made.text('a').length, made.closes('ann')]).toEqual([MANY.length, []])
  })

  test('an update sending again items the room holds, with a delete of later ones it holds, reaches the room', async () => {
    const made = await world()
    await made.window('ann')
    const doc = docOf(ANN)
    const first = since(doc, doc => doc.getText('t').insert(0, 'abc'))
    await made.send('ann', first)
    await made.send('ann', since(doc, doc => doc.getText('t').insert(3, 'def')))
    const erased = since(doc, doc => doc.getText('t').delete(4, 1))

    await made.send('ann', Y.mergeUpdates([first, erased]))

    expect([made.text('a'), made.closes('ann')]).toEqual(['abcdf', []])
  })

  test('an update deleting items the room lacks is refused, and the co-editor\'s next typing is kept', async () => {
    const made = await benTyped()
    const ahead = docOf(BEN, made.room())
    ahead.getText('t').insert(3, 'qwerty')
    ahead.getText('t').delete(3, 6)

    await made.send('ann', Y.encodeStateAsUpdate(ahead, Y.encodeStateVector(ahead)))
    await made.send('ben', since(made.ben, doc => doc.getText('t').insert(3, 'hello!')))

    expect([made.text('a'), made.room().store.pendingDs, made.closes('ann')]).toEqual(['abchello!', null, [SESSION_CLOSES.unapplied.reason]])
  })

  test('an update deleting items it brings itself reaches the room', async () => {
    const made = await world()
    await made.window('ann')
    const doc = docOf(ANN)
    const before = Y.encodeStateVector(doc)
    doc.getText('t').insert(0, 'abcdef')
    doc.getText('t').delete(1, 3)

    await made.send('ann', Y.encodeStateAsUpdate(doc, before))

    expect([made.text('a'), made.closes('ann')]).toEqual(['aef', []])
  })

  test('an update naming an ID with no items is refused, as the room would keep nothing of that ID\'s others', async () => {
    const made = await world()
    await made.window('ann')
    await made.window('ben')
    const first = since(docOf(ANN), doc => doc.getText('t').insert(0, 'abc'))

    await made.send('ann', new Uint8Array([2, ...first.slice(1, -1), 0, ANN, 0, 0]))

    expect([made.text('a'), made.closes('ann')]).toEqual(['', [SESSION_CLOSES.unapplied.reason]])
  })

  test('an update that cannot be read is refused', async () => {
    const made = await world()
    await made.window('ann')

    await made.send('ann', new Uint8Array([1, 1, 200]))

    expect(made.closes('ann')).toEqual([SESSION_CLOSES.unapplied.reason])
  })

  test('an update the owners cannot be asked about, with Redis down, closes as Redis lost', async () => {
    const made = await world()
    await made.window('ann')
    made.redis.down = true

    await made.send('ann', since(docOf(ANN), doc => doc.getText('t').insert(0, 'mine')))

    expect([made.text('a'), made.closes('ann')]).toEqual(['', [SESSION_CLOSES.redis.reason]])
  })
})

describe('the editor IDs a window\'s join newly claimed, at its first message', () => {
  const EVE = 50

  async function eveJoins(seeded = new Map<number, string>()) {
    const made = await world(token => ({ site: SITE, key: token, user: token, ...(token === 'eve' && { won: [EVE, EVE + 1] }) }), seeded)
    await made.window('ann')
    await made.authors.seed([[EVE, 'ann']])
    await made.send('ann', since(docOf(EVE), doc => doc.getText('t').insert(0, 'held ')))
    await made.authors.seed([[EVE, 'eve'], [EVE + 1, 'eve']])
    await made.window('eve')
    return made
  }

  test('an ID the room already holds is taken back, so words under it are refused, while one it lacks stays the user\'s', async () => {
    const made = await eveJoins()
    const typed = made.room().getText('t').toString()

    await made.send('eve', since(Object.assign(docOf(0, made.room()), { clientID: EVE }), doc => doc.getText('t').insert(0, 'more ')))

    expect([made.text('a'), made.closes('eve'), await made.authors.owner(EVE), await made.authors.owner(EVE + 1)]).toEqual([typed, [SESSION_CLOSES.unapplied.reason], null, 'eve'])
  })

  test('an ID the room holds that its loaded row names as the user\'s stays theirs', async () => {
    const made = await eveJoins(new Map([[EVE, 'eve']]))

    await made.send('eve', since(Object.assign(docOf(0, made.room()), { clientID: EVE }), doc => doc.getText('t').insert(0, 'more ')))

    expect([made.text('a'), made.closes('eve'), await made.authors.owner(EVE)]).toEqual(['more held ', [], 'eve'])
  })
})
