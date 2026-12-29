import { describe, expect, test } from 'vitest'
import { decodeMessage } from '../../co-editing/protocol'
import { createOwnerSite, LIVE, SITE } from '../../../../test/utils/owner-site'
import type { OwnerSite } from '../../../../test/utils/owner-site'
import { answersLocks, restore, untilGo } from '../../../../test/utils/owner-ops'
import { twoServers } from './two-servers'

function spy(site: OwnerSite) {
  const heard: { type: string, term: number }[] = []
  const client = site.redis.client('test:spy')
  client.on('message', (_channel, message) => heard.push(decodeMessage('op', message)!))
  client.subscribe(`${SITE}:op:${LIVE}#html`)
  return heard
}

describe('a text written by another server while this one has no Redis', () => {
  test('is reported once, naming the setting that links the servers', () => {
    const logged: string[] = []
    const check = twoServers({ lone: true, server: 'server-a', warn: message => logged.push(message) })
    check.seen({ server: 'server-b' })
    check.seen({ server: 'server-c' })

    expect([logged.length, logged[0]]).toEqual([1, expect.stringContaining('NUXT_CWA_REDIS_URL')])
  })

  test('is not reported when the row is this server\'s own', () => {
    const logged: string[] = []
    twoServers({ lone: true, server: 'server-a', warn: message => logged.push(message) }).seen({ server: 'server-a' })

    expect(logged).toEqual([])
  })

  test('is not reported on a server linked through Redis, where another owner is ordinary', () => {
    const logged: string[] = []
    twoServers({ lone: false, server: 'server-a', warn: message => logged.push(message) }).seen({ server: 'server-b' })

    expect(logged).toEqual([])
  })
})

describe('a Redis gap', () => {
  const wordsOf = (html: string | null | undefined) => (html ?? '').replace(/<[^>]+>/g, ' ').split(/\s+/).filter(Boolean).sort()
  const ofServer = (server: string) => (name: string) => name === `${server}:subscriber` || name === `rooms:${server}`

  test('typing that Redis drops while a server\'s subscriber reconnects is not lost: every window on it rejoins with its words', async () => {
    const site = await createOwnerSite()
    const bob = await site.open('a', 'bob')
    const alice = await site.open('b', 'alice')
    await site.advance(1000)
    bob.type('one')
    await site.advance(5000)

    site.redis.disconnect(ofServer('b'))
    alice.type('two')
    bob.type('three')
    await site.advance(1000)
    site.redis.reconnect(ofServer('b'))
    await site.settle()
    const closed = [alice.closed, bob.closed]
    alice.closed && alice.close()
    const back = alice.closed ? await alice.reconnect() : alice
    await site.advance(10_000)

    expect([closed, ...[site.stored(), back.html(), bob.html()].map(wordsOf)]).toEqual([['redis', undefined], ...Array(3).fill(['Start', 'one', 'three', 'two'])])
  })

  test('a server a Redis restart cuts off ends every join on it, so none of its windows types on while another server takes the text over and runs an op without it', async () => {
    const site = await createOwnerSite()
    const bob = await site.open('a', 'bob')
    await site.open('b', 'carol')
    await site.advance(1000)
    bob.type('mine')
    const allOf = (server: string) => (name: string) => name.startsWith(`${server}:`) || name === `rooms:${server}`

    site.api.live = { html: '<p>Start</p><p>outside</p>', version: site.api.live.version + 1 }
    site.redis.disconnect(allOf('a'))
    site.redis.restart()
    await site.advance(20_000)

    expect([site.owners(), site.stored(), bob.closed]).toEqual([['b'], '<p>Start</p><p>outside</p>', 'redis'])
  })

  test('an owner that hears a Redis restart checks its lease at once, standing down without saying it owns the text again when Redis no longer holds it', async () => {
    const site = await createOwnerSite()
    const heard = spy(site)
    await site.open('a', 'bob')
    await site.advance(1000)
    const term = site.owner('a')!.term
    heard.length = 0

    site.redis.restart()
    await site.advance(100)

    expect([heard.some(message => message.type === 'owner' && message.term === term), site.owners().some(name => site.owner(name)!.term === term)]).toEqual([false, false])
  })

  test('an owner whose subscriber reconnects says it owns the text again for its term, so a hello Redis dropped meanwhile is asked again and answered', async () => {
    const site = await createOwnerSite()
    const heard = spy(site)
    const bob = await site.open('a', 'bob')
    await site.advance(1000)
    const term = site.owner('a')!.term

    site.redis.disconnect(ofServer('a'))
    const carol = await site.open('b', 'carol')
    carol.send({ type: 'hello' })
    await site.advance(1000)
    const unanswered = carol.inbox.filter(({ type }) => type === 'hello').length
    site.redis.reconnect(ofServer('a'))
    await site.settle()

    expect([bob.closed, unanswered, carol.inbox.filter(({ type }) => type === 'hello').length, heard.filter(({ type }) => type === 'owner').map(message => message.term)]).toEqual(['redis', 0, 1, [term, term]])
  })
})

describe('a relay\'s messages to the owner', () => {
  const locks = (logged: string[]) => (server: string) => ({ log: (event: string, fields?: Record<string, unknown>) => event === 'lock' && logged.push(`${server} ${String(fields?.kind)}`) })

  test('a relay\'s messages to the owner on its own server are heard once, in the order sent', async () => {
    const logged: string[] = []
    const site = await createOwnerSite({ hooks: locks(logged) })
    const alice = answersLocks(await site.open('a', 'alice'))
    const admin = await site.request('a')
    await site.advance(1000)
    alice.type('mine')
    await site.advance(100)

    site.redis.messages.hold()
    alice.refuse()
    admin.send({ type: 'start', opId: 'op-1', op: restore() })
    await untilGo(site, admin)
    admin.send({ type: 'done', opId: 'op-1', ok: true })
    await site.advance(5000)
    site.redis.messages.release()
    await site.advance(10_000)

    expect(logged).toEqual(['a refuse', 'a restore'])
  })

  test('a new owner on the relay\'s own server hears its resent refusal before the starts it resends with it', async () => {
    const logged: string[] = []
    const site = await createOwnerSite({ hooks: locks(logged) })
    await site.open('b', 'bob')
    await site.advance(1000)
    const alice = answersLocks(await site.open('a', 'alice'))
    const admin = await site.request('a')
    await site.advance(1000)
    alice.type('mine')
    await site.advance(100)

    await site.crash('b')
    alice.refuse()
    admin.send({ type: 'start', opId: 'op-1', op: restore() })
    await site.advance(1000)
    site.redis.messages.hold()
    const go = await untilGo(site, admin, 30_000)

    expect([go, logged]).toEqual(['go', ['a refuse', 'a restore']])
  })
})
