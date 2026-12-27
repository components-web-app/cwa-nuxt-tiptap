import { describe, expect, test } from 'vitest'
import { ownChanges } from '../../co-editing/own-changes'
import { roomName } from '../../co-editing/room-name'
import { decodeStateBlob } from '../text/state-blob'
import { createOwnerSite, LIVE, SITE } from '../../../../test/utils/owner-site'
import type { Call, OwnerSite } from '../../../../test/utils/owner-site'
import { answersLocks, heardOn, restore, startOp, untilGo } from '../../../../test/utils/owner-ops'

const room = (iri: string, epoch: number) => roomName({ site: SITE, iri, field: 'html', epoch })
const isState = ({ url }: Call) => url.includes('/_/collaboration_states')
const stateOf = (call: Call) => decodeStateBlob((call.request.body as { state?: string } | undefined)?.state)
const isFence = (call: Call) => isState(call) && call.request.method === 'PATCH' && !('forVersion' in (call.request.body as object))

async function savedThenLeft(words: string[] = ['saved']) {
  const outside: string[] = []
  const site = await createOwnerSite({ hooks: server => ({ outside: iri => outside.push(`${server} ${iri}`) }) })
  const alice = await site.open('a', 'alice')
  await site.advance(1000)
  for (const word of words) {
    alice.type(word)
    await site.advance(3000)
  }
  alice.close()
  await site.advance(30_000)
  return { site, outside, heard: heardOn(site) }
}

const nobodyOwns = async (site: OwnerSite) => [await site.lease(), site.owners()]

describe('the load rule', () => {
  test('a load whose component version isn\'t the row\'s forVersion runs an outside op', async () => {
    const { site, outside, heard } = await savedThenLeft()
    const released = await nobodyOwns(site)
    site.api.live = { html: '<p>Outside</p>', version: site.api.live.version + 1 }
    await site.open('b', 'bob', { prepare: answersLocks })
    await site.advance(5000)

    expect([released, outside, heard.of('lock').length, site.projected(), site.storedState()?.epoch]).toEqual([[null, []], ['b /_api/component/html_contents/1'], 1, '<p>Outside</p>', 1])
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
    const seeds = site.calls.slice(from).filter(call => (stateOf(call)?.epoch ?? 0) > 0)
    const staleWrites = site.calls.slice(from).filter(call => call.request.method !== 'GET' && JSON.stringify(call.request.body).includes('saved'))

    expect([stale, heard.of('lock').length, seeds.length, staleWrites.length, site.texts.toHtml(site.server('b').rooms.doc(room(LIVE, 1))), bob.inbox.find(({ type }) => type === 'unlock')?.type, later.room, later.inbox]).toEqual(['<p>Start saved</p>', 1, 1, 0, '<p>Outside</p>', 'unlock', room(LIVE, 1), []])
  })

  test('a publish that landed after the takeover read is applied by the load rule', async () => {
    const { site, heard } = await savedThenLeft()
    site.fault(isFence, () => {
      site.api.live = { html: '<p>Published</p>', version: site.api.live.version + 1 }
      return undefined
    })
    await site.open('b', 'bob', { prepare: answersLocks })
    await site.advance(5000)

    expect([heard.of('lock').length, site.stored(), site.projected(), site.storedState()?.epoch]).toEqual([1, '<p>Published</p>', '<p>Published</p>', 1])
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

    expect([site.stored(), site.projected(), site.storedState()?.epoch, own.pastBase(unlock.base, unlock.prior)]).toEqual(['<p>Outside</p>', '<p>Outside</p>', 1, true])
  })

  test('a cold load after 40 saves starts no outside op', async () => {
    const { site, outside, heard } = await savedThenLeft(Array.from({ length: 40 }, (_, at) => `w${at}`))
    const bob = await site.open('b', 'bob', { prepare: answersLocks })
    await site.advance(5000)

    expect([site.api.state?.version, outside, heard.of('lock').length, bob.inbox]).toEqual([42, [], 0, []])
  })
})
