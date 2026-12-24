import { describe, expect, test } from 'vitest'
import { decodeMessage } from '../../co-editing/protocol'
import { createOwnerSite, LIVE, SITE } from '../../../../test/utils/owner-site'
import type { OwnerSite } from '../../../../test/utils/owner-site'
import type { HeldMessage } from '../../../../test/utils/fake-redis'

const OP = `${SITE}:op:${LIVE}#html`
const LEASE = `${SITE}:owner:${LIVE}#html`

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

async function passing(site: OwnerSite, ms: number, held: (message: HeldMessage) => boolean) {
  for (let at = 0; at < ms; at += 100) {
    site.redis.messages.deliver(message => !held(message))
    await site.advance(100)
  }
}

describe('leaving and release', () => {
  test('a closing connection with unsaved typing is saved at once with its cookie', async () => {
    const { site, bob } = await ready()
    const from = site.writes().length
    bob.type('bye')
    bob.close()
    await site.advance(10)

    expect([site.writes().slice(from).map(({ request }) => request.headers.cookie), site.stored()]).toEqual([['bob'], '<p>Start bye</p>'])
  })

  test('a relay keeps a closed connection\'s cookie until its leaving save answers, 10 s at most', async () => {
    const { site, alice, bob } = await ready()
    const relay = site.server('b').owning.relay
    site.fault(({ server }) => server === 'b', { delay: 3000 })
    bob.type('bye')
    bob.close()
    await site.advance(2000)
    const during = relay.holds(bob.id)
    await site.advance(1500)
    const answered = relay.holds(bob.id)
    const carol = await site.open('b', 'carol')
    site.fault(({ server }) => server === 'b', 'hang', 10)
    carol.type('bye')
    carol.close()
    await site.advance(9_900)
    const late = relay.holds(carol.id)
    await site.advance(200)

    expect([during, answered, late, relay.holds(carol.id), alice.html()]).toEqual([true, false, true, false, '<p>Start bye bye</p>'])
  })

  test('a closing connection whose typing is all saved makes no save', async () => {
    const { site, bob, heard } = await ready()
    bob.type('saved')
    await site.advance(3000)
    const from = site.writes().length
    bob.close()
    await site.advance(3000)

    expect([site.writes().length - from, heard.filter(({ type }) => type === 'left'), site.server('b').owning.relay.holds(bob.id)]).toEqual([0, [], false])
  })

  test('with no presence key left and everything saved, the owner saves, releases and unloads', async () => {
    const { site, alice, bob } = await ready()
    bob.close()
    alice.type('last')
    alice.close()
    await site.advance(20_000)

    expect([site.stored(), await site.lease(), site.owner('a'), site.server('a').rooms.direct.disconnected]).toEqual(['<p>Start last</p>', null, undefined, [alice.room]])
  })

  test('a release only deletes the lease if it is still ours', async () => {
    const site = await createOwnerSite()
    const alice = await site.open('a', 'alice')
    await site.advance(1000)
    await site.redis.client('test').set(LEASE, 'x:9', 'PX', 60_000)
    alice.close()
    await site.owner('a')!.release()

    expect(await site.lease()).toBe('x:9')
  })

  test('a join just after a release finds the lease free and takes it', async () => {
    const site = await createOwnerSite()
    const alice = await site.open('a', 'alice')
    await site.advance(1000)
    alice.close()
    for (let at = 0; at < 20 && await site.lease() !== null; at++) {
      await site.advance(500)
    }
    const bob = await site.open('b', 'bob')
    await site.advance(10)
    bob.type('back')
    await site.advance(3000)

    expect([site.owners(), site.stored()]).toEqual([['b'], '<p>Start back</p>'])
  })

  test('an owner never releases while anyone\'s typing is unsaved', async () => {
    const { site, alice, bob } = await ready()
    site.fault(({ request }) => request.method !== 'GET', 503, 1000)
    site.redis.messages.hold()
    const here = ({ channel, message, to }: HeldMessage) => to.startsWith('a:') && channel === OP && decodeMessage('op', message)?.type === 'here'
    bob.type('unsaved')
    alice.close()
    await passing(site, 60_000, here)

    expect([site.owners(), (await site.lease())?.startsWith('a:'), site.texts.toHtml(site.owner('a')!.version(LIVE)!.doc)]).toEqual([['a'], true, '<p>Start unsaved</p>'])
  })

  test('a text unloaded reopens at the row\'s epoch and merges a returning window', async () => {
    const site = await createOwnerSite()
    const alice = await site.open('a', 'alice')
    alice.type('one')
    await site.advance(3000)
    alice.offline()
    alice.close()
    alice.type('two')
    await site.advance(30_000)
    const unloaded = await site.lease()
    const back = await alice.reconnect('b')
    await site.advance(3000)

    expect([unloaded, back.room, site.owners(), site.stored()]).toEqual([null, `${SITE}${LIVE}#html@0`, ['b'], '<p>Start one two</p>'])
  })
})
