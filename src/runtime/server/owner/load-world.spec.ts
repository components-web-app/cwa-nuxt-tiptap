import { describe, expect, test } from 'vitest'
import { ownChanges } from '../../co-editing/own-changes'
import { roomName } from '../../co-editing/room-name'
import { createOwnerSite, LIVE, SITE } from '../../../../test/utils/owner-site'
import type { Call, OwnerSite } from '../../../../test/utils/owner-site'
import { answersLocks, heardOn, restore, startOp, untilGo } from '../../../../test/utils/owner-ops'

const room = (gen: number) => roomName({ site: SITE, iri: LIVE, field: 'html', gen })
const isState = ({ url }: Call) => url.includes('/_/collaboration_states')
const isFence = (call: Call) => isState(call) && call.request.method === 'PATCH' && !('forVersion' in (call.request.body as object))

async function savedThenLeft(words: string[] = ['saved']) {
  const site = await createOwnerSite()
  const alice = await site.open('a', 'alice')
  await site.advance(1000)
  for (const word of words) {
    alice.type(word)
    await site.advance(3000)
  }
  alice.close()
  await site.advance(30_000)
  return { site, heard: heardOn(site) }
}

const nobodyOwns = async (site: OwnerSite) => [await site.lease(), site.owners()]

describe('the load rule', () => {
  test('a load whose component version isn\'t the row\'s forVersion runs an outside op', async () => {
    const { site, heard } = await savedThenLeft()
    const released = await nobodyOwns(site)
    site.api.live = { html: '<p>Outside</p>', version: site.api.live.version + 1 }
    const bob = await site.open('b', 'bob', { prepare: answersLocks })
    await site.advance(5000)

    expect([released, heard.of('lock').length, bob.html(), site.projected(), site.storedState()?.gen]).toEqual([[null, []], 1, '<p>Outside</p>', '<p>Outside</p>', 0])
  })

  test('a change made while nobody had the text open is taken in once, before serving', async () => {
    const { site, heard } = await savedThenLeft()
    const stale = site.stored()
    site.api.live = { html: '<p>Outside</p>', version: site.api.live.version + 1 }
    const from = site.calls.length
    const bob = await site.open('b', 'bob', { prepare: answersLocks })
    await site.advance(5000)
    const later = await site.open('a', 'later', { prepare: answersLocks })
    await site.advance(5000)
    const seeds = site.calls.slice(from).filter(call => isState(call) && call.request.method !== 'GET' && (call.request.body as { forVersion?: number }).forVersion === site.api.live.version)
    const staleWrites = site.calls.slice(from).filter(call => call.request.method !== 'GET' && JSON.stringify(call.request.body).includes('Start saved'))

    expect([stale, heard.of('lock').length, seeds.length, staleWrites.length, site.texts.toHtml(site.server('b').rooms.doc(room(0))), bob.inbox.find(({ type }) => type === 'unlock')?.type, later.room, later.inbox]).toEqual(['<p>Start saved</p>', 1, 1, 0, '<p>Outside</p>', 'unlock', room(0), []])
  })

  test('a write that landed after the take\'s read is taken in as a change from outside at the next save, never saved over', async () => {
    const { site, heard } = await savedThenLeft()
    site.fault(isFence, () => {
      site.api.live = { html: '<p>Published</p>', version: site.api.live.version + 1 }
      return undefined
    })
    const bob = await site.open('b', 'bob', { prepare: answersLocks })
    await site.advance(5000)
    bob.type('more')
    await site.advance(5000)
    const unlock = bob.inbox.find(({ type }) => type === 'unlock') as { notice?: string } | undefined

    expect([heard.of('lock').length, unlock?.notice, site.stored(), site.projected(), bob.html()]).toEqual([1, 'Changed outside the editor', '<p>Published</p>', '<p>Published</p>', '<p>Published</p>'])
  })

  test('an op queued before the load rule\'s outside op never saves over the write it found, and unsaved typing is shown to its window', async () => {
    const { site } = await savedThenLeft()
    site.api.live = { html: '<p>Outside</p>', version: site.api.live.version + 1 }
    site.fault(isFence, { delay: 3000 })
    const bob = await site.open('b', 'bob', { prepare: answersLocks })
    const own = ownChanges(bob.doc, () => false)
    bob.type('typed')
    const request = await startOp(site, 'b', restore())
    await untilGo(site, request)
    request.send({ type: 'done', opId: request.opId, ok: true })
    await site.advance(5000)
    const unlock = bob.inbox.find(({ type }) => type === 'unlock') as { base: Uint8Array, prior?: Uint8Array }

    expect([site.stored(), site.projected(), site.storedState()?.gen, own.pastBase(unlock.base, unlock.prior)]).toEqual(['<p>Outside</p>', '<p>Outside</p>', 0, true])
  })

  test('a cold load after 40 saves starts no outside op', async () => {
    const { site, heard } = await savedThenLeft(Array.from({ length: 40 }, (_, at) => `w${at}`))
    const bob = await site.open('b', 'bob', { prepare: answersLocks })
    await site.advance(5000)

    expect([site.api.state?.version, heard.of('lock').length, bob.inbox.filter(({ type }) => type !== 'hello')]).toEqual([42, 0, []])
  })

  test('an owner that stands down before its op\'s edit is saved leaves its room without that edit, so the next owner never saves it over a later write', async () => {
    const site = await createOwnerSite()
    const alice = await site.open('a', 'alice', { prepare: answersLocks })
    await site.advance(1000)
    site.fault(call => isState(call) && call.request.method === 'PATCH', 'hang')
    site.api.live = { html: '<p>Start</p><p>outside</p>', version: site.api.live.version + 1 }
    alice.send({ type: 'refresh' })
    await site.advance(2000)
    site.api.live = { html: '<p>Start</p>', version: site.api.live.version + 1 }
    site.redis.restart()
    await site.advance(30_000)
    const bob = await site.open('a', 'bob', { prepare: answersLocks })
    await site.advance(1000)
    bob.type('more')
    await site.advance(5000)

    expect([site.owners(), site.writes().filter(({ request }) => JSON.stringify(request.body).includes('outside')), site.stored()]).toEqual([['a'], [], '<p>Start more</p>'])
  })
})

describe('a load of a text the API stores in its own form', () => {
  const ownForm = () => ({ live: { html: '<p>First<br />line</p>', version: 1 }, stores: (html: string) => html.replaceAll('<br>', '<br />') })

  test('holds what the API stored as saved, so a refresh finding nothing changed outside runs no op and the typing since the load is saved', async () => {
    const site = await createOwnerSite(ownForm())
    const heard = heardOn(site)
    const bob = await site.open('b', 'bob', { prepare: answersLocks })
    await site.advance(1000)
    bob.type('unsaved')
    await site.advance(10)
    bob.send({ type: 'refresh' })
    await site.advance(5000)

    expect([heard.of('lock').length, site.stored(), bob.html()]).toEqual([0, '<p>First unsaved<br />line</p>', '<p>First unsaved<br>line</p>'])
  })

  test('takes up a version moved on with its HTML unchanged at the first save, which saves the typing with no op', async () => {
    const site = await createOwnerSite(ownForm())
    const heard = heardOn(site)
    const bob = await site.open('b', 'bob', { prepare: answersLocks })
    await site.advance(1000)
    site.api.live = { ...site.api.live, version: site.api.live.version + 1 }
    bob.type('unsaved')
    await site.advance(5000)

    expect([heard.of('lock').length, site.stored(), bob.html()]).toEqual([0, '<p>First unsaved<br />line</p>', '<p>First unsaved<br>line</p>'])
  })
})
