import { describe, expect, test } from 'vitest'
import * as Y from 'yjs'
import { seedFrom } from './seed'
import { encodeStateBlob } from '../text/state-blob'
import { createOwnerSite, LIVE } from '../../../../test/utils/owner-site'
import type { OwnerSite } from '../../../../test/utils/owner-site'
import { answersLocks, deleteDraft, DRAFT, heardOn, publish, restore, runOp } from '../../../../test/utils/owner-ops'

async function ready(options: Parameters<typeof createOwnerSite>[0] = {}) {
  const site = await createOwnerSite(options)
  const alice = answersLocks(await site.open('a', 'alice'))
  await site.advance(1000)
  return { site, alice, heard: heardOn(site) }
}

const drafted = { publishable: true, draft: { iri: DRAFT, html: '<p>Draft</p>', version: 1 } }
const clientsIn = (y: Uint8Array) => [...Y.decodeStateVector(Y.encodeStateVectorFromUpdate(y)).keys()]
const restoreTo = (site: OwnerSite, html: string) => () => {
  site.api.live = { html, version: site.api.live.version + 1 }
}
const stateWrites = (site: OwnerSite) => site.writes().filter(({ url, request }) => url.includes('/_/collaboration_states/') && (request.body as Record<string, unknown>)?.forVersion !== undefined)

describe('seed', () => {
  test('each seed is the stored state plus one diff to the new HTML, in a scratch doc', async () => {
    const { site } = await ready()
    const stored = site.storedState()!.y
    const seed = seedFrom(stored, '<p>Start again</p>', site.texts)
    const doc = new Y.Doc()
    Y.applyUpdate(doc, seed)
    const added = clientsIn(seed).filter(client => !clientsIn(stored).includes(client))

    expect([site.texts.toHtml(doc), Y.encodeStateVectorFromUpdate(Y.diffUpdate(stored, Y.encodeStateVectorFromUpdate(seed))).length <= 1, added.length]).toEqual(['<p>Start again</p>', true, 1])
  })

  test('every seed is built from the stored state of the last save that landed, never from the cut itself', async () => {
    const { site, alice } = await ready()
    alice.type('unsaved')
    site.api.live = { html: '<p>Outside</p>', version: site.api.live.version + 1 }
    await runOp(site, 'b', restore())

    expect([site.projected(), site.storedState()?.epoch, clientsIn(site.storedState()!.y).includes(alice.doc.clientID)]).toEqual(['<p>Outside</p>', 1, false])
  })

  test('the seed is one state-only PATCH `{forVersion, y, epoch + 1, term}`', async () => {
    const { site } = await ready()
    const from = site.writes().length
    await runOp(site, 'b', restore(), restoreTo(site, '<p>Earlier</p>'))
    const seeds = site.writes().slice(from).filter(({ request }) => (request.body as Record<string, unknown>)?.forVersion !== undefined)
    const body = seeds[0]!.request.body as Record<string, unknown>

    expect([seeds.length, Object.keys(body).sort(), body.forVersion, JSON.parse(body.state as string).epoch, JSON.parse(body.state as string).term, seeds[0]!.request.headers['if-match']]).toEqual([1, ['forVersion', 'htmlHash', 'state'], site.api.live.version, 1, site.owner('a')!.term, expect.stringMatching(/^"\d+"$/)])
  })

  test('a publish seeds P from P\'s stored state plus the diff to P\'s new HTML, at P\'s own epoch plus one', async () => {
    const site = await createOwnerSite(drafted)
    answersLocks(await site.open('a', 'pat'))
    const dora = answersLocks(await site.open('b', 'dora', { iri: DRAFT }))
    await site.advance(1000)
    dora.type('drafted')
    await site.advance(3000)
    const liveClients = clientsIn(site.storedState(LIVE)!.y)
    await runOp(site, 'a', publish(), () => site.api.publish())

    expect([site.stored(), site.projected(), site.storedState()?.epoch, liveClients.every(client => clientsIn(site.storedState()!.y).includes(client)), clientsIn(site.storedState()!.y).includes(dora.doc.clientID), site.api.stateOf(DRAFT)]).toEqual(['<p>Draft drafted</p>', '<p>Draft drafted</p>', 1, true, false, undefined])
  })

  test('a publish never moves P\'s epoch backwards', async () => {
    const site = await createOwnerSite(drafted)
    const row = (epoch: number) => {
      const doc = new Y.Doc()
      site.texts.replace(doc, '<p>Start</p>')
      return { state: encodeStateBlob({ y: Y.encodeStateAsUpdate(doc), epoch, term: 1 }), htmlHash: 'h', version: 1 }
    }
    site.api.state = row(7)
    site.api.draftState = row(2)
    answersLocks(await site.open('a', 'pat'))
    await site.advance(1000)
    await runOp(site, 'a', publish(), () => site.api.publish())

    expect(site.storedState()?.epoch).toBe(8)
  })

  test('a delete of D leaves P\'s row untouched', async () => {
    const site = await createOwnerSite(drafted)
    answersLocks(await site.open('a', 'pat'))
    answersLocks(await site.open('b', 'dora', { iri: DRAFT }))
    await site.advance(3000)
    const before = structuredClone(site.api.state)
    const from = site.writes().length
    await runOp(site, 'a', deleteDraft(), () => site.api.discard())

    expect([site.api.state, site.writes().slice(from).filter(({ url }) => url.includes(String(before?.iri)))]).toEqual([before, []])
  })

  test('a hard-deleted target ends its rooms', async () => {
    const { site, alice, heard } = await ready()
    await runOp(site, 'b', { kind: 'delete', iri: LIVE, targetIri: LIVE }, () => site.fault(({ url, request }) => request.method === 'GET' && url.endsWith(LIVE), 404, 1000))

    expect([heard.of('ended').map(({ room, name }) => [room, name]), alice.inbox.map(({ type }) => type), site.owner('a')?.versions().length ?? 0]).toEqual([[[alice.room, LIVE]], ['lock', 'ended'], 0])
  })

  test('a seed is never written twice with different contents for one epoch', async () => {
    const { site } = await ready()
    let raced = false
    site.fault(({ url, request }) => {
      const body = request.body as Record<string, unknown> | undefined
      if (raced || !url.includes('/_/collaboration_states/') || body?.forVersion === undefined) {
        return false
      }
      raced = true
      return true
    }, 412)
    await runOp(site, 'b', restore(), restoreTo(site, '<p>Earlier</p>'))
    const states = stateWrites(site).map(({ request }) => (request.body as Record<string, unknown>).state)

    expect([states.length, new Set(states).size, site.projected(), site.storedState()?.epoch]).toEqual([2, 1, '<p>Earlier</p>', 1])
  })

  test('a seed is never written over a row a newer owner has fenced', async () => {
    const { site } = await ready()
    await runOp(site, 'b', restore(), () => {
      restoreTo(site, '<p>Earlier</p>')()
      const blob = site.storedState()!
      site.api.state = { state: encodeStateBlob({ ...blob, term: 9 }), htmlHash: site.api.state!.htmlHash, version: site.api.state!.version + 1, forVersion: site.api.state!.forVersion }
    })

    expect([site.storedState()?.term, site.storedState()?.epoch]).toEqual([9, 0])
  })

  test('applying the seed is nobody\'s typing', async () => {
    const { site, heard } = await ready()
    const bob = answersLocks(await site.open('b', 'bob'))
    await runOp(site, 'b', restore(), restoreTo(site, '<p>Earlier</p>'))
    const from = site.writes().length
    await site.advance(10_000)

    expect([heard.of('typed').filter(({ conn }) => conn === bob.id), site.writes().slice(from)]).toEqual([[], []])
  })
})
