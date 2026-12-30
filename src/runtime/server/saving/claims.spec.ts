import { describe, expect, test } from 'vitest'
import * as Y from 'yjs'
import { decodeMessage, encodeMessage } from '../../co-editing/protocol'
import { acceptedIfWhole } from '../text/update-guard'
import { createTypists } from './unsaved'
import { connectionOf, connectionOrigin } from '../../../../test/utils/fake-rooms'
import { createOwnerSite, LIVE, SITE, typeInto } from '../../../../test/utils/owner-site'
import type { OwnerSite } from '../../../../test/utils/owner-site'
import type { HeldMessage } from '../../../../test/utils/fake-redis'
import { decodeBlob } from '../../../../test/utils/signed-blobs'
import { userOf } from '../../../../test/utils/fake-cwa-api'
import { sizeOf } from '../../co-editing/delete-sets'

const OP = `${SITE}:op:${LIVE}#html`

function heardOn(site: OwnerSite) {
  const heard: Record<string, any>[] = []
  const client = site.redis.client('test:op')
  client.on('message', (_channel, message) => heard.push(decodeMessage('op', message)!))
  client.subscribe(OP)
  return heard
}

async function ready() {
  const site = await createOwnerSite()
  const alice = await site.open('a', 'alice')
  await site.advance(1000)
  const bob = await site.open('b', 'bob')
  await site.advance(1000)
  return { site, alice, bob, heard: heardOn(site) }
}

const fromB = ({ channel, message }: HeldMessage) => channel.startsWith('hocuspocus:') && JSON.parse(message).from === 'b'

async function passing(site: OwnerSite, ms: number, held: (message: HeldMessage) => boolean) {
  for (let at = 0; at < ms; at += 100) {
    site.redis.messages.deliver(message => !held(message))
    await site.advance(100)
  }
  site.redis.messages.deliver(message => !held(message))
  await site.settle()
}

function typist() {
  const doc = new Y.Doc()
  const claims: string[] = []
  const typists = createTypists({ connectionOf, claim: conn => claims.push(conn) })
  typists.watch('c', { room: 'room', doc, ids: new Set() })
  const type = (word: string, clientID = doc.clientID) => {
    const window = new Y.Doc()
    window.clientID = clientID
    Y.applyUpdate(window, Y.encodeStateAsUpdate(doc))
    typeInto(window, word)
    const update = Y.encodeStateAsUpdate(window, Y.encodeStateVector(doc))
    Y.applyUpdate(doc, update, connectionOrigin('c', acceptedIfWhole(doc, update)))
  }
  return { doc, claims, typists, type, snapshot: () => Y.encodeSnapshot(Y.snapshot(doc)) }
}

describe('claims and saved', () => {
  test('every change a window makes sends the owner its credit, with its user, a higher count, and what it changed since the last save that held it', async () => {
    const { site, bob, heard } = await ready()
    const credits = () => heard.filter(({ type, conn }) => type === 'typed' && conn === bob.id)
    const seen: Record<string, any>[] = []
    const after = async (change: () => void) => {
      change()
      await site.settle()
      seen.push(credits().at(-1)!)
    }
    await after(() => bob.type('one'))
    await after(() => bob.erase(2))
    await site.advance(3000)
    await after(() => bob.type('three'))
    const typed = (message: Record<string, any>) => Y.decodeSnapshot(message.credit).sv.has(bob.doc.clientID)
    const erased = (message: Record<string, any>) => sizeOf(Y.decodeSnapshot(message.credit).ds)

    expect(seen.map(message => [message.user, message.room, message.seq > (seen[seen.indexOf(message) - 1]?.seq ?? 0), typed(message), erased(message)])).toEqual([
      [userOf('bob'), bob.room, true, true, 0],
      [userOf('bob'), bob.room, true, true, 2],
      [userOf('bob'), bob.room, true, true, 0],
    ])
  })

  test('`saved` carries the snapshot of the state that was written', async () => {
    const { site, alice, heard } = await ready()
    site.fault(({ request }) => request.method === 'PATCH', { delay: 2000 })
    alice.type('one')
    await site.advance(1000)
    const stored = new Y.Doc()
    Y.applyUpdate(stored, site.storedState()!.y)
    const version = site.api.state!.version
    alice.type('two')
    await site.advance(1500)
    const saved = heard.find(({ type }) => type === 'saved')!

    expect([Y.equalSnapshots(Y.decodeSnapshot(saved.snapshot), Y.snapshot(stored)), saved.version, saved.room]).toEqual([false, version + 1, alice.room])
    const written = new Y.Doc()
    Y.applyUpdate(written, decodeBlob(...(({ state, htmlHash }) => [state, htmlHash] as const)((site.writes().at(-2)!.request.body as { collaborationStates: { html: { state: string, htmlHash: string } } }).collaborationStates.html))!.y)
    expect(Y.equalSnapshots(Y.decodeSnapshot(saved.snapshot), Y.snapshot(written))).toBe(true)
  })

  test('a `saved` that overtakes typing across Redis clears no claim', async () => {
    const { site, alice, bob, heard } = await ready()
    site.redis.messages.hold()
    bob.type('bob')
    alice.type('alice')
    await passing(site, 3000, fromB)
    const early = [site.stored(), site.server('b').owning.relay.claimed(bob.id), heard.filter(({ type, conn }) => type === 'typed' && conn === bob.id).length]
    site.redis.messages.release()
    await site.advance(3000)

    expect([early, ['bob', 'alice'].every(word => site.stored()?.includes(word)), site.server('b').owning.relay.claimed(bob.id)]).toEqual([['<p>Start alice</p>', true, 2], true, false])
  })

  test('a save that took its state before a window\'s credit was heard ends that window\'s claim, so a later save of someone else\'s words never goes with their cookie', async () => {
    const site = await createOwnerSite({ servers: ['a', 'b', 'c'] })
    const alice = await site.open('a', 'alice')
    await site.advance(1000)
    const bob = await site.open('b', 'bob')
    const carol = await site.open('c', 'carol')
    await site.advance(1000)
    const typedFrom = (server: string) => ({ channel, message }: HeldMessage) => {
      const op = channel === OP ? decodeMessage('op', message) : undefined
      return op?.type === 'typed' && op.server === server
    }
    site.redis.messages.hold()
    bob.type('bob')
    await passing(site, 200, typedFrom('b'))
    alice.type('alice')
    await passing(site, 5000, typedFrom('b'))
    const saved = site.stored()
    site.redis.messages.release()
    await site.advance(1000)
    const from = site.writes().length
    site.redis.messages.hold()
    carol.type('carol')
    await passing(site, 5000, typedFrom('c'))
    site.redis.messages.release()
    await site.advance(1000)

    expect([saved, site.stored(), site.writes().slice(from).some(({ request }) => request.headers.cookie === 'bob')]).toEqual(['<p>Start bob alice</p>', '<p>Start bob alice carol</p>', false])
  })

  test('a save that holds all of a claimed window\'s typing claims it once more, with nothing', () => {
    const { typists, type, snapshot } = typist()
    type('one')

    const told = typists.saved('room', snapshot())
    const { credit } = typists.creditOf('c')!

    expect([told, typists.claimed('c'), Y.decodeSnapshot(credit).sv.size, typists.saved('room', snapshot())]).toEqual([['c'], false, 0, []])
  })

  test('a claim clears only when all its connection\'s changes are in the snapshot', () => {
    const { typists, type, snapshot } = typist()
    type('one')
    const first = snapshot()
    type('two')

    expect([typists.saved('room', first), typists.claimed('c'), typists.saved('room', snapshot()), typists.claimed('c')]).toEqual([['c'], true, ['c'], false])
  })

  test('a connection that only deleted keeps its claim until a save holds the deletes', () => {
    const { doc, typists, snapshot } = typist()
    const window = new Y.Doc()
    typeInto(window, 'saved')
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(window))
    const before = snapshot()
    const line = (window.getXmlFragment('default').get(0) as Y.XmlElement).get(0) as Y.XmlText
    line.delete(0, 2)
    const update = Y.encodeStateAsUpdate(window, Y.encodeStateVector(doc))
    Y.applyUpdate(doc, update, connectionOrigin('c', acceptedIfWhole(doc, update)))

    expect([typists.claimed('c'), typists.saved('room', before), typists.claimed('c'), typists.saved('room', snapshot()), typists.claimed('c')]).toEqual([true, ['c'], true, ['c'], false])
  })

  test('a connection whose clientID Yjs changed keeps the claim for every id it used', () => {
    const { doc, typists, type } = typist()
    type('one', 11)
    const onlyFirst = new Y.Doc()
    Y.applyUpdate(onlyFirst, Y.encodeStateAsUpdate(doc))
    type('two', 12)
    const later = new Y.Doc()
    Y.applyUpdate(later, Y.encodeStateAsUpdate(doc))
    const missingFirst = Y.encodeSnapshot(Y.createSnapshot(Y.snapshot(later).ds, new Map([[12, Y.getState(later.store, 12)]])))

    expect([typists.saved('room', missingFirst), typists.claimed('c'), typists.saved('room', Y.encodeSnapshot(Y.snapshot(later))), typists.claimed('c')]).toEqual([['c'], true, ['c'], false])
  })

  test('on `owner(term)`, each relay resends every open claim to the new owner', async () => {
    const { site, bob, heard } = await ready()
    site.redis.messages.hold()
    bob.type('bob')
    await passing(site, 200, fromB)
    await site.redis.client('test').publish(OP, encodeMessage('op', { type: 'owner', term: 9, server: 'c' }))
    await passing(site, 100, fromB)

    expect(heard.filter(({ type, conn }) => type === 'typed' && conn === bob.id).map(({ term }) => term)).toEqual([0, 9])
  })

  test('typing claimed to an owner that just released is saved by the next owner', async () => {
    const site = await createOwnerSite()
    const alice = await site.open('a', 'alice')
    await site.advance(1000)
    site.redis.messages.hold()
    const toA = ({ channel, message, to }: HeldMessage) => to.startsWith('a:') ? channel === OP && decodeMessage('op', message)?.type === 'here' : channel.startsWith('hocuspocus:') && to === 'rooms:a'
    const bob = await site.open('b', 'bob')
    const roomState = ({ channel, message, to }: HeldMessage) => channel.startsWith('hocuspocus:') && (to === 'rooms:b' || JSON.parse(message).ask === true)
    for (let round = 0; round < 3; round++) {
      site.redis.messages.deliver(roomState)
      await site.settle()
    }
    await bob.joined
    bob.type('bob')
    alice.close()
    await passing(site, 6000, toA)
    const released = await site.lease()
    site.redis.messages.release()
    await site.advance(10_000)

    expect([released?.startsWith('a:'), site.owners(), site.stored(), site.writes().at(-1)?.request.headers.cookie]).toEqual([false, ['b'], '<p>Start bob</p>', 'bob'])
  })

  test('a stale read never makes saved typing look unsaved, or the reverse', () => {
    const { typists, type, snapshot } = typist()
    type('one')
    const older = snapshot()
    type('two')
    const newer = snapshot()

    expect([typists.saved('room', newer), typists.claimed('c'), typists.saved('room', older), typists.claimed('c')]).toEqual([['c'], false, [], false])

    const again = typist()
    again.type('one')
    const first = again.snapshot()
    again.type('two')

    expect([again.typists.saved('room', first), again.typists.claimed('c')]).toEqual([['c'], true])
  })

  test('a relay re-sends `typed` every 5 s until a `saved` snapshot covers its connection', async () => {
    const { site, bob, heard } = await ready()
    let down = true
    site.fault(({ request }) => down && request.method === 'PATCH', () => ({ status: 503, headers: {}, body: {} }), 1000)
    const typed = () => heard.filter(({ type, conn }) => type === 'typed' && conn === bob.id).length
    bob.type('waiting')
    await site.advance(12_000)
    const unsaved = typed()
    down = false
    await site.advance(3000)
    const covered = typed()
    await site.advance(15_000)

    expect([unsaved, typed() - covered, site.stored()]).toEqual([3, 0, '<p>Start waiting</p>'])
  })

  test('an owner whose proxied write gets no answer in 10 s settles it by re-reading and saves with another cookie', async () => {
    const site = await createOwnerSite({ servers: ['a', 'b', 'c'] })
    await site.open('a', 'alice')
    await site.advance(1000)
    const carol = await site.open('c', 'carol')
    const bob = await site.open('b', 'bob')
    await site.advance(1000)
    site.redis.messages.hold()
    const deaf = ({ channel }: HeldMessage) => channel === `${SITE}:relay:b`
    carol.type('carol')
    await passing(site, 100, deaf)
    bob.type('bob')
    let askedAt: number | undefined
    for (let at = 0; at < 15_000; at += 100) {
      askedAt ??= site.redis.messages.waiting.some(deaf) ? site.clock.now() : undefined
      site.redis.messages.deliver(message => !deaf(message))
      await site.advance(100)
    }
    const reread = site.calls.find(({ request, at }) => request.method === 'GET' && at > askedAt!)!

    const next = site.writes().find(({ at }) => at >= reread.at)!

    expect([reread.at - askedAt! >= 9_900 && reread.at - askedAt! <= 10_200, next.request.headers.cookie, next.at - reread.at < 100, site.stored()]).toEqual([true, 'carol', true, '<p>Start carol bob</p>'])
  })

  test('a relay that dies after its write landed leaves the owner a lost answer, which it settles as its own save, told to the windows as saved, with no lock and nothing saved twice', async () => {
    const reports: string[] = []
    const site = await createOwnerSite({ servers: ['a', 'b', 'c'], hooks: () => ({ report: (_room, message) => reports.push(message) }) })
    await site.open('a', 'alice')
    await site.advance(1000)
    const carol = await site.open('c', 'carol')
    const bob = await site.open('b', 'bob')
    await site.advance(1000)
    const heard = heardOn(site)
    site.fault(call => call.server === 'b' && call.request.method === 'PATCH' && !call.url.includes('collaboration_states'), { landsAt: 50, delay: 60_000 })
    bob.type('bob')
    await site.advance(600)
    await site.crash('b')
    reports.length = 0
    await site.advance(15_000)
    const told = reports.map(message => Object.keys(JSON.parse(message))[0])
    const settled = site.writes().length
    carol.type('carol')
    await site.advance(3000)
    const after = site.writes().slice(settled).filter(({ url }) => !url.includes('collaboration_states'))

    expect([heard.filter(({ type }) => type === 'lock').length, told.includes('saved'), site.stored(), after.map(({ request }) => request.headers.cookie)]).toEqual([0, true, '<p>Start bob carol</p>', ['carol']])
  })

  test('a live relay whose two answers were lost is tried again 30 s later, and its typist\'s next words are saved with their own cookie', async () => {
    const { site, bob } = await ready()
    site.redis.messages.hold()
    const deaf = ({ channel }: HeldMessage) => channel === `${SITE}:relay:b`
    for (const word of ['lost', 'twice']) {
      bob.type(word)
      await passing(site, 25_000, deaf)
    }
    await passing(site, 31_000, () => false)
    bob.type('again')
    await passing(site, 5000, () => false)

    expect([site.stored(), site.writes().at(-1)!.request.headers.cookie]).toEqual(['<p>Start lost twice again</p>', 'bob'])
  })

  test('any answer through a relay makes its other connections usable again at once', async () => {
    const { site, bob } = await ready()
    const bea = await site.open('b', 'bea')
    await site.advance(1000)
    site.redis.messages.hold()
    const deaf = ({ channel }: HeldMessage) => channel === `${SITE}:relay:b`
    for (const word of ['lost', 'twice']) {
      bob.type(word)
      await passing(site, 25_000, deaf)
    }
    bea.type('heard')
    await passing(site, 3000, () => false)
    bob.type('again')
    await passing(site, 3000, () => false)

    expect([site.stored(), site.writes().slice(-2).map(({ request }) => request.headers.cookie)]).toEqual(['<p>Start lost twice heard again</p>', ['bea', 'bob']])
  })

  test('a claim whose relay\'s presence has expired is never tried again', async () => {
    const site = await createOwnerSite({ servers: ['a', 'b', 'c'] })
    const alice = await site.open('a', 'alice')
    await site.advance(1000)
    const bob = await site.open('b', 'bob')
    await site.open('c', 'carol')
    await site.advance(1000)
    site.redis.messages.hold()
    const deaf = ({ channel }: HeldMessage) => channel === `${SITE}:relay:b`
    for (const word of ['lost', 'twice']) {
      bob.type(word)
      await passing(site, 25_000, deaf)
    }
    await site.crash('b')
    const from = site.redis.messages.waiting.filter(deaf).length
    for (const word of ['one', 'two', 'three']) {
      alice.type(word)
      await passing(site, 40_000, deaf)
    }

    expect([site.redis.messages.waiting.filter(deaf).length - from, site.writes().at(-1)!.request.headers.cookie]).toEqual([0, 'alice'])
  })

  test('a relay that stays present but never answers is asked again only once every 30 s after two lost answers, and the text is saved with another cookie', async () => {
    const { site, bob } = await ready()
    site.redis.messages.hold()
    const deaf = ({ channel }: HeldMessage) => channel === `${SITE}:relay:b`
    const words = Array.from({ length: 15 }, (_, at) => `w${at}`)
    for (const word of words) {
      bob.type(word)
      await passing(site, 20_000, deaf)
    }

    const asked = site.redis.messages.waiting.filter(message => deaf(message) && message.to === 'b:subscriber')

    expect([asked.length, site.stored(), site.writes().at(-1)!.request.headers.cookie, site.writes().at(-1)!.request.headers['x-cwa-background']]).toEqual([8, `<p>Start ${words.join(' ')}</p>`, 'alice', '1'])
  })

  test('with nobody on the owner\'s server, a present relay that never answers is asked the write, the re-read, and then once every 30 s', async () => {
    const site = await createOwnerSite({ servers: ['a', 'b', 'c'] })
    const alice = await site.open('a', 'alice')
    await site.advance(1000)
    const bob = await site.open('b', 'bob')
    await site.open('c', 'carol')
    await site.advance(1000)
    alice.close()
    await site.advance(1000)
    site.redis.messages.hold()
    const deaf = ({ channel }: HeldMessage) => channel === `${SITE}:relay:b`
    const words = Array.from({ length: 10 }, (_, at) => `w${at}`)
    for (const word of words) {
      bob.type(word)
      await passing(site, 20_000, deaf)
    }
    const asked = site.redis.messages.waiting.filter(message => deaf(message) && message.to === 'b:subscriber')

    expect([site.owners(), asked.length, site.stored(), site.writes().at(-1)!.request.headers.cookie]).toEqual([['a'], 7, `<p>Start ${words.join(' ')}</p>`, 'carol'])
  })

  test('the base a cut is given is the row\'s stored y and its snapshot after the last write that landed', async () => {
    const { site, alice } = await ready()
    alice.type('landed')
    await site.advance(3000)
    const landed = site.storedState()!.y
    site.fault(({ request }) => request.method === 'PATCH', 'lost')
    alice.type('lost')
    await site.advance(1000)
    const { saved } = site.owner('a')!.room()!
    const doc = new Y.Doc()
    Y.applyUpdate(doc, landed)

    expect([Buffer.from(saved.y).equals(Buffer.from(landed)), Y.equalSnapshots(saved.snapshot, Y.snapshot(doc))]).toEqual([true, true])
  })
})
