import { describe, expect, test, vi } from 'vitest'
import { createOwnerSite, LIVE, rowFor, SITE } from '../../../../test/utils/owner-site'
import type { Call, OwnerSite } from '../../../../test/utils/owner-site'
import { answersLocks, deleteDraft, restore, runOp, startOp, untilGo } from '../../../../test/utils/owner-ops'
import { createStateBlobs } from '../text/state-blob'
import { siteBlobs, TEST_TEXT } from '../../../../test/utils/signed-blobs'
import { createTexts } from '../text/text'
import { namesOf } from './names'
import * as Y from 'yjs'
import { opsUnheard, rangesOf } from '../../co-editing/delete-sets'
import type { Messages, OpRan } from '../../co-editing/protocol'

type Hello = Extract<Messages['toWindow'], { type: 'hello' }>

const present = vi.hoisted(() => ({ failing: false }))

vi.mock('./present', async (original) => {
  const real = await original<typeof import('./present')>()
  return { ...real, rememberedGen: (...given: Parameters<typeof real.rememberedGen>) => present.failing ? Promise.reject(new Error('Connection is closed.')) : real.rememberedGen(...given) }
})

const STATES = '/_/collaboration_states'

const row = (term: number, words = ['Start'], gen = 0) => rowFor(words, { term, gen })
const isState = ({ url }: Call) => url.includes(STATES)

function stateCalls(site: OwnerSite) {
  return site.calls.filter(isState).map(call => ({ method: call.request.method, ifMatch: call.request.headers['if-match'], body: call.request.body as Record<string, unknown> | undefined, status: call.response?.status }))
}

describe('taking a text', () => {
  test('taking ownership reads each row, then writes the term with If-Match on it', async () => {
    const site = await createOwnerSite({ state: row(4) })
    await site.open('a')
    await site.advance(1000)

    expect(stateCalls(site).map(({ method, ifMatch }) => [method, ifMatch])).toEqual([['GET', undefined], ['PATCH', '"3"']])
    expect([site.storedState()?.term, site.api.state?.version]).toEqual([5, 4])
  })

  test('the server that takes a text logs its lease with the count it took, then the term it loaded the text at', async () => {
    const logged: { server: string, event: string, fields?: Record<string, unknown> }[] = []
    const site = await createOwnerSite({ state: row(4), hooks: server => ({ log: (event, fields) => logged.push({ server, event, fields }) }) })
    await site.open('a')
    await site.advance(1000)

    expect(logged.filter(({ event }) => ['lease', 'loaded'].includes(event)).map(({ server, event, fields }) => [server, event, fields?.term])).toEqual([['a', 'lease', 1], ['a', 'loaded', 5]])
  })

  test('a loaded owner raises Redis\'s term counter to its term above the rows\'', async () => {
    const site = await createOwnerSite({ state: row(7) })
    await site.open('a')
    await site.advance(1000)

    expect([site.owner('a')?.term, Number(await site.redis.client('test').get(namesOf(site.text).term))]).toEqual([8, 8])
  })

  test('a new owner\'s next save records the op count Redis holds when it is above every row\'s', async () => {
    const site = await createOwnerSite({ state: rowFor(['Start'], { term: 4, ops: 2 }) })
    await site.redis.client('test').set(`${SITE}:ops:${LIVE}#html`, '9')
    const alice = await site.open('a', 'alice')
    await site.advance(1000)
    alice.type('more')
    await site.advance(10_000)

    expect([site.stored(), site.storedState()?.ops]).toEqual(['<p>Start more</p>', 9])
  })

  test('a new owner answers a hello with the Deletes its rows record, so a window that missed one while the text changed server still hears of it', async () => {
    const deletes = [{ ops: 3, opId: 'op-3', notice: 'Deleted by Ann' }]
    const site = await createOwnerSite({ state: rowFor(['Start'], { term: 4, ops: 3, deletes }) })
    const alice = await site.open('a', 'alice')
    await site.advance(1000)
    alice.send({ type: 'hello' })
    await site.advance(1000)

    expect(alice.inbox.filter(({ type }) => type === 'hello')).toMatchObject([{ ops: 3, deletes }])
  })

  test('a new owner keeps the ops\' records its rows hold in the row it fences and answers a hello with them, so a window that was away during one while the text changed server can still keep its words', async () => {
    const ran = [{ ops: 3, saved: new Uint8Array([0]), removed: new Uint8Array([0, 0]) }]
    const site = await createOwnerSite({ state: rowFor(['Start'], { term: 4, ops: 3, ran }) })
    const alice = await site.open('a', 'alice')
    await site.advance(1000)
    alice.send({ type: 'hello' })
    await site.advance(1000)

    expect([alice.inbox.filter(({ type }) => type === 'hello'), site.storedState()?.term, site.storedState()?.ran]).toMatchObject([[{ ops: 3, ran }], 5, ran])
  })

  test('a Restore\'s record, with what its edit removed, is in the row its save wrote and every save after, and in the hello of the owner that takes the text after a restart', async () => {
    const site = await createOwnerSite()
    const alice = await site.open('a', 'alice', { prepare: answersLocks })
    await site.advance(1000)
    alice.type('typed')
    await site.advance(3000)
    await runOp(site, 'a', restore(), () => {
      site.api.live = { html: '<p>Restored</p>', version: site.api.live.version + 1 }
    })
    await site.advance(3000)
    const stored = site.storedState()?.ran
    alice.type('more')
    await site.advance(3000)
    const saved = [site.stored(), site.storedState()?.ran]
    site.redis.restart()
    await site.advance(30_000)
    const again = await site.open('a', 'alice', { doc: alice.doc, prepare: answersLocks })
    await site.advance(1000)
    again.send({ type: 'hello' })
    await site.advance(1000)
    const heard = again.inbox.filter(({ type }) => type === 'hello').map(hello => 'ran' in hello && hello.ran)

    expect([stored?.map(({ ops }) => ops), stored?.[0] && rangesOf(Y.decodeSnapshot(stored[0].removed).ds).size > 0, saved, heard]).toEqual([[1], true, ['<p>Restored more</p>', stored], [stored]])
  })

  test('a window that left with its words unheard as saved, and was away while a Restore took them out, finds them counted as the Restore\'s in the hello of the owner that takes the text after a restart, so it can keep them', async () => {
    const site = await createOwnerSite()
    const alice = await site.open('a', 'alice', { prepare: answersLocks })
    await site.advance(1000)
    alice.type('typed')
    await site.advance(100)
    alice.close()
    const last = new Y.Doc()
    Y.applyUpdate(last, Y.encodeStateAsUpdate(alice.doc))
    await site.advance(3000)
    const bob = await site.open('a', 'bob', { prepare: answersLocks })
    await site.advance(1000)
    await runOp(site, 'a', restore(), () => {
      site.api.live = { html: '<p>Restored</p>', version: site.api.live.version + 1 }
    })
    await site.advance(3000)
    bob.close()
    site.redis.restart()
    await site.advance(30_000)
    const again = await site.open('a', 'alice', { doc: alice.doc, prepare: answersLocks })
    await site.advance(1000)
    again.send({ type: 'hello' })
    await site.advance(1000)
    const hello = again.inbox.find(({ type }) => type === 'hello') as { ops: number, ran?: OpRan[] }
    const unheard = opsUnheard(last, again.doc, hello.ran ?? [], 0, hello.ops)
    const typed = Y.decodeUpdate(Y.encodeStateAsUpdate(last)).structs.filter(struct => struct instanceof Y.Item && (struct.content as { str?: string }).str?.includes('typed'))

    expect([site.stored(), hello.ops, unheard?.length, typed.length > 0 && typed.every(struct => Y.isDeleted(unheard![0]!.ds, struct.id))]).toEqual(['<p>Restored</p>', 1, 1, true])
  })

  test('a hello while an op runs names the ops before it, with none of its records, so the window still counts that op as unheard, and one after it ends names it', async () => {
    const site = await createOwnerSite()
    const alice = await site.open('a', 'alice', { prepare: answersLocks })
    await site.advance(1000)
    alice.type('typed')
    await site.advance(3000)
    const request = await startOp(site, 'a', restore())
    await untilGo(site, request)
    site.api.live = { html: '<p>Restored</p>', version: site.api.live.version + 1 }
    alice.send({ type: 'hello' })
    await site.advance(500)
    request.send({ type: 'done', opId: 'op-1', ok: true })
    await site.advance(1000)
    alice.send({ type: 'hello' })
    await site.advance(500)
    const hellos = (alice.inbox.filter(({ type }) => type === 'hello') as Hello[]).map(hello => [hello.ops, hello.ran?.map(({ ops }) => ops) ?? []])

    expect([site.stored(), hellos]).toEqual(['<p>Restored</p>', [[0, []], [1, [1]]]])
  })

  test('a Delete is still named in the hello of the owner that takes the text after a restart, with its op count and notice', async () => {
    const site = await createOwnerSite({ publishable: true })
    const alice = await site.open('a', 'alice', { prepare: answersLocks })
    await site.advance(1000)
    alice.type('drafted')
    await site.advance(3000)
    await runOp(site, 'a', deleteDraft(), () => site.api.discard(), { opId: 'op-del' })
    await site.advance(3000)
    site.redis.restart()
    await site.advance(30_000)
    const again = await site.open('a', 'alice', { doc: alice.doc, prepare: answersLocks })
    await site.advance(1000)
    again.send({ type: 'hello' })
    await site.advance(1000)

    expect([site.api.draft, again.inbox.filter(({ type }) => type === 'hello').map(hello => 'deletes' in hello && hello.deletes)]).toEqual([undefined, [[{ ops: 1, opId: 'op-del', notice: 'Deleted', saved: expect.any(Uint8Array), removed: expect.any(Uint8Array) }]]])
  })

  test('a Delete the module refused, with nobody typing after, is never named in the hello of the owner that takes the text after a restart', async () => {
    const site = await createOwnerSite({ publishable: true })
    const alice = await site.open('a', 'alice', { prepare: answersLocks })
    await site.advance(1000)
    alice.type('drafted')
    await site.advance(3000)
    await runOp(site, 'a', deleteDraft(), () => {}, { opId: 'op-del', ok: false })
    await site.advance(3000)
    site.redis.restart()
    await site.advance(30_000)
    const again = await site.open('a', 'alice', { doc: alice.doc, prepare: answersLocks })
    await site.advance(1000)
    again.send({ type: 'hello' })
    await site.advance(1000)

    expect([!!site.api.draft, again.inbox.filter(({ type }) => type === 'hello').map(hello => 'deletes' in hello ? hello.deletes : 'none')]).toEqual([true, ['none']])
  })

  test.each([
    ['the live row', 'the draft row'],
    ['the draft row', 'the live row'],
  ])('a Delete %s names and %s names undone is never named in a new owner\'s hello, and the save after keeps it undone', async (named) => {
    const draft = `${LIVE}-draft-1`
    const ran = { ops: 3, opId: 'op-3', notice: 'Deleted' }
    const undone = { ...ran, undone: true as const }
    const [live, drafted] = named === 'the live row' ? [ran, undone] : [undone, ran]
    const site = await createOwnerSite({ publishable: true, draft: { iri: draft, html: '<p>Start</p>', version: 1 }, state: rowFor(['Start'], { ops: 3, deletes: [live] }) })
    site.api.draftState = { ...rowFor(['Start'], { ops: 3, deletes: [drafted] }), forVersion: 1 }
    const alice = await site.open('a', 'alice', { iri: draft })
    await site.advance(1000)
    alice.send({ type: 'hello' })
    await site.advance(1000)
    alice.type('more')
    await site.advance(10_000)

    expect([alice.inbox.filter(({ type }) => type === 'hello').map(hello => 'deletes' in hello ? hello.deletes : 'none'), site.storedState(draft)?.deletes]).toEqual([['none'], [undone]])
  })

  test('the rows a new owner fences, and each save after, still record the Deletes before it', async () => {
    const deletes = [{ ops: 3, opId: 'op-3', notice: 'Deleted by Ann' }]
    const site = await createOwnerSite({ state: rowFor(['Start'], { term: 4, ops: 3, deletes }) })
    const alice = await site.open('a', 'alice')
    await site.advance(1000)
    const fenced = site.storedState()
    alice.type('more')
    await site.advance(10_000)

    expect([fenced?.term, fenced?.deletes, site.stored(), site.storedState()?.deletes]).toEqual([5, deletes, '<p>Start more</p>', deletes])
  })

  test('a load that finds the component deleted closes every window on the text as gone', async () => {
    const site = await createOwnerSite({ state: row(4) })
    site.api.remove(LIVE)
    const alice = await site.open('a', 'alice')
    await site.advance(1000)

    expect(alice.closed).toBe('gone')
  })

  test('a load whose reads fail leaves every window on the text open', async () => {
    const site = await createOwnerSite({ state: row(4) })
    site.fault(({ request }) => request.method === 'GET', () => ({ status: 503, headers: {}, body: {} }), 1000)
    const alice = await site.open('a', 'alice')
    await site.advance(1000)

    expect(alice.closed).toBeUndefined()
  })

  test.each([
    ['whose gen Redis cannot read', 'unread'],
    ['that can choose no gen below 2^31', 'spent'],
  ])('a load %s gives the text\'s lease back, leaves every window on the text open, and logs why', async (_, why) => {
    const logs: string[] = []
    const site = await createOwnerSite({ hooks: () => ({ log: (event, fields) => logs.push(`${event} ${String(fields?.error ?? '')}`) }), live: { html: '<p>From the HTML</p>', version: 2 }, state: rowFor(['Old'], { gen: 2 ** 31 - 1, signedWith: createStateBlobs('another secret, of at least 32 characters').of(TEST_TEXT) }) })
    why === 'spent' ? await site.redis.client('test').set(namesOf(site.text).gen, String(2 ** 31 - 1)) : present.failing = true
    const alice = await site.open('a', 'alice')
    await site.advance(1000)
    present.failing = false

    expect([await site.lease(), alice.closed, logs.filter(line => line.startsWith('load failed ')).length]).toEqual([null, undefined, 1])
  })

  test('the fence, GETs, load rule and re-reads go through the proxy with an open connection\'s cookie', async () => {
    const site = await createOwnerSite({ state: row(1) })
    const alice = await site.open('a', 'alice')
    await site.advance(1000)
    const bob = await site.open('b', 'bob')
    alice.close()
    await site.advance(1000)
    const from = site.calls.length
    site.api.conflicts = 1
    bob.type('more')
    await site.advance(3000)
    const after = site.calls.slice(from)

    expect([site.owners(), after.map(({ request }) => request.method), after.every(({ request, server }) => request.headers.cookie === 'bob' && server === 'b')]).toEqual([['a'], ['PATCH', 'GET', 'GET', 'PATCH'], true])
  })

  test('the owner\'s load reads with a cookie on its own server, and a save\'s re-read goes as the one whose save it is', async () => {
    const site = await createOwnerSite({ state: row(1) })
    await site.redis.client('test').set(`example.com:owner:${LIVE}#html`, 'gone:1', 'PX', 3000)
    const bob = await site.open('b', 'bob')
    await site.open('a', 'alice')
    await site.advance(3000)
    site.server('a').owning.own(site.text)
    await site.advance(4000)
    const load = site.calls.length
    site.api.conflicts = 1
    bob.type('more')
    await site.advance(3000)
    const who = (calls: Call[]) => [...new Set(calls.map(({ request, server }) => `${server} ${request.headers.cookie}`))]

    expect([site.owners(), who(site.calls.slice(0, load)), who(site.calls.slice(load).filter(({ request }) => request.method === 'GET'))]).toEqual([['a'], ['a alice'], ['b bob']])
  })

  test('a socketless admin\'s open start request counts as an open connection', async () => {
    const site = await createOwnerSite()
    const request = await site.request('a', 'admin')
    await site.advance(30_000)

    expect([site.owners(), site.calls.every(({ request: sent }) => sent.headers.cookie === 'admin'), site.calls.length > 0]).toEqual([['a'], true, true])

    request.close()
    await site.advance(20_000)

    expect([site.owners(), await site.lease()]).toEqual([[], null])
  })

  test('the fence write sends no forVersion, so an unseen outside write stays visible', async () => {
    const site = await createOwnerSite({ state: { ...row(1), forVersion: 1 } })
    site.api.live = { html: '<p>Changed outside</p>', version: 2 }
    const window = await site.open('a', 'alice', { prepare: answersLocks })
    await site.advance(5000)
    const fence = stateCalls(site).find(({ method }) => method === 'PATCH')?.body

    expect([Object.keys(fence ?? {}), window.html(), site.api.state?.forVersion]).toEqual([['state', 'htmlHash'], '<p>Changed outside</p>', 2])
  })

  test('a fence refused by a newer row re-reads and tries again while the row\'s term is lower', async () => {
    const site = await createOwnerSite({ state: row(1) })
    site.fault(call => isState(call) && call.request.method === 'PATCH', (call) => {
      site.api.state = { ...row(1, ['Newer']), version: 7 }
      return { status: 412, headers: {}, body: { detail: 'stale', call: call.url } }
    })
    await site.open('a')
    await site.advance(1000)

    expect(stateCalls(site).map(({ method, ifMatch, status }) => [method, ifMatch, status])).toEqual([['GET', undefined, 200], ['PATCH', '"3"', 412], ['GET', undefined, 200], ['PATCH', '"7"', 200]])
    expect([site.owners(), site.storedState()?.term]).toEqual([['a'], 2])
  })

  test('a fence that finds a higher term stops, and the server takes the text again at once above that term', async () => {
    const site = await createOwnerSite({ state: row(1) })
    site.fault(call => isState(call) && call.request.method === 'PATCH', () => {
      site.api.state = { ...row(99), version: 7 }
      return { status: 412, headers: {}, body: {} }
    })
    await site.open('a')
    await site.advance(1000)

    expect([site.owners(), site.owner('a')?.term, site.storedState()?.term, stateCalls(site).filter(({ method }) => method === 'PATCH').length]).toEqual([['a'], 100, 100, 2])
  })

  test('a paused old owner\'s late fence fails If-Match and never lowers the term', async () => {
    const site = await createOwnerSite({ state: row(1) })
    site.fault(call => isState(call) && call.request.method === 'GET' && call.server === 'a', { delay: 20_000 })
    await site.open('a')
    site.clock.pause('a')
    await site.open('b')
    await site.advance(20_000)
    await site.clock.resume('a')
    await site.advance(1000)
    const writes = site.writes().filter(({ response }) => response && response.status < 300)

    expect([site.owners(), site.storedState()?.term, writes.map(({ server }) => server)]).toEqual([['b'], 2, ['b']])
  })

  test('every write after the fence uses If-Match on the row version the owner holds (I8)', async () => {
    const site = await createOwnerSite({ state: row(1) })
    const window = await site.open('a')
    await site.advance(1000)
    const writes: [string | undefined, number][] = []
    site.fault(() => true, (call) => {
      call.request.method !== 'GET' && writes.push([call.request.headers['if-match'], isState(call) ? site.api.state!.version : site.api.live.version])
      return undefined
    }, 1000)
    for (const word of ['one', 'two', 'three']) {
      window.type(word)
      await site.advance(3000)
    }
    window.erase(6)
    await site.advance(3000)
    window.type('x')
    window.erase(2)
    await site.advance(3000)

    expect([writes.length, writes.every(([ifMatch, version]) => ifMatch === `"${version}"`)]).toEqual([5, true])
  })

  test.each([
    ['naming windows waits for that server, and fails the op when it never acks', '{"z1":"room"}', 'fail'],
    ['naming none waits for nobody', '{}', 'go'],
  ])('a presence key for the text from a server the owner has not heard %s', async (_name, conns, answer) => {
    const site = await createOwnerSite()
    await site.redis.client('test').set(`${SITE}:here:${LIVE}#html:z`, conns, 'PX', 60_000)
    await site.open('a', 'alice', { prepare: answersLocks })
    await site.advance(1000)
    const request = await startOp(site, 'a', restore())

    expect(await untilGo(site, request)).toBe(answer)
  })

  test('a version with no row is built from its HTML, and its row is created', async () => {
    const site = await createOwnerSite({ live: { html: '<p>From the HTML</p>', version: 2 } })
    const window = await site.open('a')
    await site.advance(1000)

    expect([stateCalls(site).map(({ method }) => method), site.api.state?.forVersion, site.storedState()?.gen, window.html(), site.projected()]).toEqual([['GET', 'POST'], 2, 0, '<p>From the HTML</p>', '<p>From the HTML</p>'])
  })

  describe('a version whose stored row can\'t be used', () => {
    const other = createStateBlobs('another secret, of at least 32 characters').of(TEST_TEXT)
    const tampered = () => {
      const stored = rowFor(['Old'])
      return { ...stored, state: JSON.stringify({ ...JSON.parse(stored.state), y: JSON.parse(rowFor(['Other']).state).y }) }
    }

    test.each([
      ['signed under another secret', rowFor(['Old'], { signedWith: other })],
      ['with its state changed after it was signed', tampered()],
      ['of the earlier form', { ...rowFor(['Old']), state: JSON.stringify({ doc: 'AAA=', ledger: { at: {} } }) }],
      ['copied from another text', rowFor(['Old'], { signedWith: siteBlobs.of({ ...TEST_TEXT, iri: '/_api/component/html_contents/2' }) })],
      ['put back beside the hash of newer HTML', { ...rowFor(['Old']), htmlHash: createTexts([]).hash('<p>From the HTML</p>') }],
    ])('%s, is rebuilt from its HTML under a new lineage, written over that row', async (_name, state) => {
      const site = await createOwnerSite({ live: { html: '<p>From the HTML</p>', version: 2 }, state })
      const version = site.api.state!.version
      await site.open('a')
      await site.advance(1000)
      const window = await site.open('a')
      await site.advance(1000)

      expect([stateCalls(site).map(({ method, ifMatch }) => [method, ifMatch]), site.api.state?.version, site.storedState()?.lineage === 'l-1', window.html(), site.projected()]).toEqual([[['GET', undefined], ['PATCH', `"${version}"`]], version + 1, false, '<p>From the HTML</p>', '<p>From the HTML</p>'])
    })

    test('is rebuilt one generation above the one it names, at or below the one Redis remembers, so a window on that generation\'s room is moved to the new one', async () => {
      const site = await createOwnerSite({ live: { html: '<p>From the HTML</p>', version: 2 }, state: rowFor(['Old'], { gen: 2, signedWith: other }) })
      await site.redis.client('test').set(namesOf(site.text).gen, '2')
      await site.open('a')
      await site.advance(1000)
      const stale = await site.open('b', 'bob', { gen: 2 })
      await site.advance(5000)

      expect([site.storedState()?.gen, stale.inbox.filter(({ type }) => type === 'lineage'), stale.closed]).toEqual([3, [{ type: 'lineage', gen: 3 }], 'lineage'])
    })

    test('is rebuilt one generation above every gen a window is on, so those windows are moved to the new one', async () => {
      const site = await createOwnerSite({ live: { html: '<p>From the HTML</p>', version: 2 }, state: rowFor(['Old'], { gen: 2, signedWith: other }) })
      await site.redis.client('test').set(namesOf(site.text).gen, '2')
      const ahead = await site.open('b', 'bob', { gen: 3 })
      await site.advance(5000)

      expect([site.storedState()?.gen, ahead.inbox.filter(({ type }) => type === 'lineage'), ahead.closed]).toEqual([4, [{ type: 'lineage', gen: 4 }], 'lineage'])
    })

    test('is rebuilt one generation above it, past a window on a gen more than one above, which is moved down to the new one', async () => {
      const site = await createOwnerSite({ live: { html: '<p>From the HTML</p>', version: 2 }, state: rowFor(['Old'], { gen: 2, signedWith: other }) })
      await site.redis.client('test').set(namesOf(site.text).gen, '2')
      const ahead = await site.open('b', 'bob', { gen: 7 })
      await site.advance(5000)

      expect([site.storedState()?.gen, ahead.inbox.filter(({ type }) => type === 'lineage'), ahead.closed]).toEqual([3, [{ type: 'lineage', gen: 3 }], 'lineage'])
    })

    test('signed, on a gen below the one Redis remembers for its text, is rebuilt above that gen under a new lineage', async () => {
      const site = await createOwnerSite({ live: { html: '<p>Old</p>', version: 2 }, state: { ...rowFor(['Old'], { gen: 1 }), forVersion: 2 } })
      await site.redis.client('test').set(namesOf(site.text).gen, '4')
      await site.open('a')
      await site.advance(1000)

      expect([site.storedState()?.gen, site.storedState()?.lineage === 'l-1', await site.redis.client('test').get(namesOf(site.text).gen)]).toEqual([5, false, '5'])
    })

    test('signed, on a gen below the one its text was last open at more than a week ago, is rebuilt above that gen', async () => {
      const site = await createOwnerSite({ live: { html: '<p>Old</p>', version: 2 }, state: { ...rowFor(['Old'], { gen: 4 }), forVersion: 2 } })
      const window = await site.open('a')
      await site.advance(1000)
      window.close()
      await site.advance(60_000)
      await site.advance(8 * 24 * 3_600_000)
      site.api.state = { ...rowFor(['Old'], { gen: 1 }), forVersion: 2 }
      await site.open('a')
      await site.advance(1000)

      expect([site.owner('a')?.room()?.gen, site.storedState()?.lineage === 'l-1']).toEqual([5, false])
    })

    test('signed, on the gen Redis remembers for its text, loads as written', async () => {
      const site = await createOwnerSite({ live: { html: '<p>Old</p>', version: 2 }, state: { ...rowFor(['Old'], { gen: 4 }), forVersion: 2 } })
      await site.redis.client('test').set(namesOf(site.text).gen, '4')
      await site.open('a')
      await site.advance(1000)

      expect([site.owner('a')?.room()?.gen, site.storedState()?.lineage]).toEqual([4, 'l-1'])
    })

    test('a draft\'s, on a gen below the one Redis remembers for its text, is rebuilt above that gen', async () => {
      const draft = `${LIVE}-draft-1`
      const site = await createOwnerSite({ publishable: true, draft: { iri: draft, html: '<p>Start</p>', version: 1 } })
      site.api.draftState = { ...rowFor(['Start'], { gen: 1 }), forVersion: 1 }
      await site.redis.client('test').set(namesOf(site.text).gen, '4')
      await site.open('a', 'alice', { iri: draft })
      await site.advance(1000)

      expect(site.owner('a')?.room()?.gen).toBe(5)
    })

    test('an older one of this text put back with its own hash, beside newer HTML, loads as written for other HTML: its history kept and the stored HTML put in as an outside change', async () => {
      const site = await createOwnerSite({ live: { html: '<p>Newer</p>', version: 2 }, state: { ...rowFor(['Old']), forVersion: 2 } })
      const window = await site.open('a', 'alice', { prepare: answersLocks })
      await site.advance(5000)

      expect([site.storedState()?.lineage, window.html(), site.projected(), site.stored()]).toEqual(['l-1', '<p>Newer</p>', '<p>Newer</p>', '<p>Newer</p>'])
    })

    test('signed under the site\'s secret, it loads as it is', async () => {
      const site = await createOwnerSite({ live: { html: '<p>Old</p>', version: 2 }, state: { ...rowFor(['Old']), forVersion: 2 } })
      const window = await site.open('a')
      await site.advance(1000)

      expect([stateCalls(site).map(({ method }) => method), site.storedState()?.lineage, window.html()]).toEqual([['GET', 'PATCH'], 'l-1', '<p>Old</p>'])
    })
  })

  test.each([500, 409, 412])('a lost row create (%i) re-reads and serves the winner\'s y', async (status) => {
    const site = await createOwnerSite({ live: { html: '<p>Start</p>', version: 1 } })
    site.fault(call => isState(call) && call.request.method === 'POST', () => {
      site.api.state = { ...row(0, ['Winner']), forVersion: 1 }
      return { status, headers: {}, body: {} }
    })
    const window = await site.open('a')
    await site.advance(1000)

    expect([window.html(), site.owners()]).toEqual(['<p>Winner</p>', ['a']])
  })

  test('a seed written over a row it couldn\'t read, refused because another server wrote the row first, loads that row', async () => {
    const site = await createOwnerSite({ live: { html: '<p>Start</p>', version: 1 }, state: rowFor(['Old'], { signedWith: createStateBlobs('another secret, of at least 32 characters').of(TEST_TEXT) }) })
    site.fault(call => isState(call) && call.request.method === 'PATCH', () => {
      site.api.state = { ...row(0, ['Winner']), forVersion: 1, version: 7 }
      return { status: 412, headers: {}, body: {} }
    })
    const window = await site.open('a')
    await site.advance(1000)

    expect([window.html(), site.owners()]).toEqual(['<p>Winner</p>', ['a']])
  })

  test('a new row whose create was refused, and that lands only after it was read back, is never taken for another server\'s', async () => {
    const logs: string[] = []
    const site = await createOwnerSite({ live: { html: '<p>Start</p>', version: 1 }, hooks: () => ({ log: event => logs.push(event) }) })
    let created: Record<string, unknown> | undefined
    site.fault(call => isState(call) && call.request.method === 'POST', (call) => {
      created = call.request.body as Record<string, unknown>
      return { status: 503, headers: {}, body: {} }
    })
    site.fault(call => isState(call) && call.request.method === 'GET' && !!created, () => undefined)
    site.fault(call => isState(call) && call.request.method === 'GET' && !!created, () => {
      site.api.state = { ...created, version: 1 } as typeof site.api.state
      return undefined
    })
    await site.open('a')
    await site.advance(1000)

    expect([logs.includes('stand-down'), await site.lease()]).toEqual([false, null])
  })

  test('a 500 creating the row, with none stored after it, fails the load', async () => {
    const site = await createOwnerSite()
    site.fault(call => isState(call) && call.request.method === 'POST', 500)
    await site.open('a')
    await site.advance(1000)

    expect([site.owners(), site.owner('a'), await site.lease()]).toEqual([[], undefined, null])
  })
})
