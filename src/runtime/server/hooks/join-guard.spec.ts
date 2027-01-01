import { describe, expect, test } from 'vitest'
import { authFrame, createGuardedServers, SITE, typed, updateFrame } from '../../../../test/utils/relay-sockets'
import { createJoinGuard, SESSION_MS } from './join-guard'
import { SESSION_CLOSES } from './closes'

const guarded = () => createGuardedServers(redis => createJoinGuard({ redis }).extension)

describe('the join guard', () => {
  test('lets a session in once, and its typing reaches the room', async () => {
    const world = await guarded()
    const window = world.connect('a')

    await window.send(authFrame('s1'), updateFrame('s1', typed('hello')))

    expect([world.text('a'), window.closes('s1'), await world.redis.client('test').pttl(`${SITE}:session:s1`)]).toEqual(['hello', [], SESSION_MS])
  })

  test('34: a session that joins a second time, on the same server or another, is closed and its typing never lands', async () => {
    const world = await guarded()
    await world.connect('a').send(authFrame('s1'), updateFrame('s1', typed('first')))
    const again = world.connect('a')
    const elsewhere = world.connect('b')

    await again.send(authFrame('s1'), updateFrame('s1', typed('again')))
    await elsewhere.send(authFrame('s1'), updateFrame('s1', typed('elsewhere')))

    expect([world.text('a'), world.text('b'), again.closes('s1'), elsewhere.closes('s1')]).toEqual(['first', '', [SESSION_CLOSES.seen.reason], [SESSION_CLOSES.seen.reason]])
  })

  test('33: typing queued while the socket was down never reaches the room after the reconnect, on either server', async () => {
    const world = await guarded()
    await world.connect('a').send(authFrame('stays'))
    await world.connect('b').send(authFrame('stays-b'))
    const before = world.connect('a')
    await before.send(authFrame('s1'), updateFrame('s1', typed('sent')))
    before.drop()
    await world.settle()

    const back = world.connect('a')
    const other = world.connect('b')
    await back.send(authFrame('s1'), updateFrame('s1', typed(' queued')))
    await other.send(authFrame('s1'), updateFrame('s1', typed(' queued')))

    expect([world.text('a'), world.text('b'), back.closes('s1'), other.closes('s1')]).toEqual(['sent', '', [SESSION_CLOSES.seen.reason], [SESSION_CLOSES.seen.reason]])
  })

  test('35 and 11: a message from a session the server cut or closed is dropped, even one already waiting behind its first', async () => {
    const world = await guarded()
    await world.connect('a').send(authFrame('stays'))
    const window = world.connect('a')
    await window.send(authFrame('s1'), updateFrame('s1', typed('kept')))
    const session = world.sessions('a').find(({ sessionId }) => sessionId === 's1')

    window.send(updateFrame('s1', typed(' late')), updateFrame('s1', typed(' later')))
    session!.close(SESSION_CLOSES.cut)
    await world.settle()
    await window.send(updateFrame('s1', typed(' after')))

    expect(world.text('a')).toBe('kept')
  })

  test('a session closed while the guard is still asking Redis about it lets none of its messages in', async () => {
    const world = await guarded()
    await world.connect('a').send(authFrame('stays'))
    const window = world.connect('a')
    await window.send(authFrame('s1'))
    const session = world.sessions('a').find(({ sessionId }) => sessionId === 's1')

    window.send(updateFrame('s1', typed('early')))
    session!.close(SESSION_CLOSES.cut)
    await world.settle()

    expect(world.text('a')).toBe('')
  })

  test('a join with no session id is closed and changes nothing, so no plain-name connection catches another session\'s messages', async () => {
    const world = await guarded()
    const plain = world.connect('a')

    await plain.send(authFrame(), updateFrame(undefined, typed('plain')))

    expect([world.text('a'), plain.closes(), world.sessions('a')]).toEqual(['', [SESSION_CLOSES.plain.reason], []])
  })

  test('a session the guard cannot ask Redis about is closed to try again later, and nothing of it lands', async () => {
    const world = await guarded()
    world.redis.down = true
    const window = world.connect('a')

    await window.send(authFrame('s1'), updateFrame('s1', typed('away')))

    expect([world.text('a'), window.closes('s1')]).toEqual(['', [SESSION_CLOSES.tryAgain.reason]])
  })

  test('asks Redis once per session, however many messages it sends', async () => {
    const sets: unknown[][] = []
    const world = await createGuardedServers(redis => createJoinGuard({ redis: { ...redis, set: (...given) => (sets.push(given), redis.set(...given)) } }).extension)
    const window = world.connect('a')

    await window.send(authFrame('s1'), updateFrame('s1', typed('a')), updateFrame('s1', typed('b')))

    expect([sets, world.text('a').length]).toEqual([[[`${SITE}:session:s1`, '1', 'PX', SESSION_MS, 'NX']], 2])
  })
})
