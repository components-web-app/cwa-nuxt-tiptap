import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { freshServer } from '../../../test/utils/session-server'
import type { SessionServer } from '../../../test/utils/session-server'
import { room, sessionWindow, stubPage } from '../../../test/utils/session-window'
import type { SessionWindow } from '../../../test/utils/session-window'
import { closeTabSocket } from './socket'
import { HELLO_MS } from './text-session'

vi.mock('@hocuspocus/provider', async () => (await import('../../../test/utils/session-server')).hocuspocusDouble)

let server: SessionServer

beforeEach(() => {
  vi.useFakeTimers()
  stubPage()
  server = freshServer()
})

afterEach(() => {
  closeTabSocket()
  vi.useRealTimers()
})

const sent = (window: SessionWindow, type: string) => server.heardFrom(window.provider()).filter(message => message.type === type)

async function takenOutWhileAway({ lockReached = false } = {}) {
  const window = await sessionWindow()
  server.state.base = server.save(room())
  window.type('one two three four five ')
  await window.settle()
  const stored = server.text(room())
  server.issuing.hold = true
  if (lockReached) {
    server.lock(room(), 'refuse-1')
    await window.settle()
  }
  server.close(window.provider(), 'cwa:closed')
  await window.settle()
  server.set(room(), 'Hello')
  server.state.ops++
  Object.assign(server.state, { notice: 'Ann\'s unsaved changes were taken out', noticeOp: 'refuse-1', base: server.save(room()) })
  await window.settle(6000)
  server.releaseIds()
  await window.settle(HELLO_MS)
  return { window, stored }
}

async function keepMine(window: SessionWindow) {
  const shown = window.session.conflict.value?.text
  await window.session.keepMine()
  await window.settle()
  const { opId } = sent(window, 'start').at(-1) as { opId: string }
  server.lock(room(), opId)
  await window.settle()
  server.set(room(), shown!)
  server.unlock(room(), { opId, saved: server.save(room()), notice: 'Ann kept their version' })
  await window.settle()
  return shown
}

describe.each([false, true])('Keep mine after a take-out of an unconfirmed window while away (lock reached first: %s)', (lockReached) => {
  test('the conflict shows on the rejoin, and after Keep mine the text is unlocked and typing reaches the room', async () => {
    const { window, stored } = await takenOutWhileAway({ lockReached })
    const shown = await keepMine(window)
    const state = { locked: window.session.locked.value, keeping: window.session.keeping.value, conflict: window.session.conflict.value, input: window.input.locked, ladder: window.session.ladder.value }

    window.type('six seven eight ', 0)
    await window.settle(1000)

    expect([stored, shown, state, window.keys, server.text(room())]).toEqual([
      'one two three four five Hello',
      'one two three four five Hello',
      { locked: false, keeping: false, conflict: undefined, input: false, ladder: state.ladder },
      [],
      'six seven eight one two three four five Hello',
    ])
  })
})

describe('Keep mine after the rejoin\'s take-out, variants', () => {
  async function rejoined({ helloLate = false } = {}) {
    const window = await sessionWindow()
    server.state.base = server.save(room())
    window.type('one two three four five ')
    await window.settle()
    server.issuing.hold = true
    server.close(window.provider(), 'cwa:closed')
    await window.settle()
    server.set(room(), 'Hello')
    server.state.ops++
    Object.assign(server.state, { notice: 'taken out', noticeOp: 'refuse-1', base: server.save(room()) })
    const hello = server.answer.hello
    helloLate && (server.answer.hello = () => undefined)
    await window.settle(6000)
    server.releaseIds()
    await window.settle(HELLO_MS + 10)
    if (helloLate) {
      server.answer.hello = hello
      server.tell(room(), hello(server.room(room()))!)
      await window.settle()
    }
    return window
  }

  test.each([false, true])('a keep the server never answers (hello late: %s) leaves the text unlocked, and typing reaches the room', async (helloLate) => {
    const window = await rejoined({ helloLate })
    const shown = window.session.conflict.value?.text
    await window.session.keepMine()
    await window.settle(12_000)
    const state = { locked: window.session.locked.value, keeping: window.session.keeping.value, input: window.input.locked, ladder: window.session.ladder.value, unreachable: window.session.unreachable.value }

    window.type('six ', 0)
    await window.settle(1000)

    expect([shown, state, window.keys, server.text(room())]).toEqual(['one two three four five Hello', { locked: false, keeping: false, input: false, ladder: undefined, unreachable: false }, [], 'six Hello'])
  })

  test.each([false, true])('a keep through the module\'s popover (hello late: %s), locked and unlocked, leaves typing reaching the room', async (helloLate) => {
    const window = await rejoined({ helloLate })
    const shown = window.session.conflict.value?.text
    await window.popover()!.keepMine()
    await window.settle()
    const { opId } = sent(window, 'start').at(-1) as { opId: string }
    server.lock(room(), opId)
    await window.settle()
    server.set(room(), shown!)
    server.unlock(room(), { opId, saved: server.save(room()) })
    await window.settle()

    window.type('six ', 0)
    await window.settle(1000)

    expect([window.input.locked, window.session.keeping.value, window.session.ladder.value, server.text(room())]).toEqual([false, false, undefined, 'six one two three four five Hello'])
  })
})

describe('Keep mine after the rejoin\'s take-out, the owner never answering the rejoin', () => {
  test('the conflict decided without a hello, then Keep mine: typing is held unseen, never reaching the room', async () => {
    const window = await sessionWindow()
    server.state.base = server.save(room())
    window.type('one two three four five ')
    await window.settle()
    server.issuing.hold = true
    server.close(window.provider(), 'cwa:closed')
    await window.settle()
    server.set(room(), 'Hello')
    server.state.ops++
    Object.assign(server.state, { notice: 'taken out', noticeOp: 'refuse-1', base: server.save(room()) })
    server.answer.hello = () => undefined
    await window.settle(6000)
    server.releaseIds()
    await window.settle(HELLO_MS + 10)
    const shown = window.session.conflict.value
    await window.session.keepMine()
    await window.settle(10_000)
    const after = { locked: window.session.locked.value, keeping: window.session.keeping.value, input: window.input.locked, ladder: window.session.ladder.value, unreachable: window.session.unreachable.value }

    window.type('six ', 0)
    await window.settle(1000)

    expect([shown, after, window.keys, server.text(room())]).toEqual([{ text: 'one two three four five Hello' }, { locked: false, keeping: false, input: false, ladder: undefined, unreachable: false }, [], 'six Hello'])
  })
})

describe('a Keep mine whose start is never answered', () => {
  test('gives the conflict message back, with its words, once its limit passes, and stops saying it waits', async () => {
    const window = await sessionWindow()
    const prior = server.save(room())
    window.type('mine ')
    await window.settle()
    server.lock(room())
    await window.settle()
    server.set(room(), 'Restored')
    server.unlock(room(), { saved: prior, notice: 'Restored by Ann' })
    await window.settle()
    const shown = window.session.conflict.value

    await window.session.keepMine()
    await window.settle()
    const waiting = [window.session.conflict.value, window.session.keeping.value, sent(window, 'start').length]
    await window.settle(60_000)

    expect([waiting, window.session.conflict.value, window.session.keeping.value, window.session.ladder.value, window.builds.length]).toEqual([[undefined, true, 1], { text: 'mine Hello', notice: 'Restored by Ann' }, false, undefined, 1])
  })
})

describe('a window closed as unconfirmed as its tab\'s socket drops and comes back, rejoining', () => {
  test.each([['the socket back before the ID', false], ['the socket back after the ID', true]])('%s says hello, is greeted, and its typing reaches the room', async (_, idFirst) => {
    const window = await sessionWindow()
    server.state.base = server.save(room())
    window.type('one two three four five ')
    await window.settle()
    server.issuing.hold = true
    const old = window.provider()
    server.close(old, 'cwa:closed')
    server.socket().drop()
    await window.settle(3000)
    server.set(room(), 'Hello')
    server.state.ops++
    Object.assign(server.state, { notice: 'taken out', noticeOp: 'refuse-1', base: server.save(room()) })
    idFirst && server.releaseIds()
    await window.settle()
    server.socket().back()
    await window.settle()
    idFirst || server.releaseIds()
    await window.settle(HELLO_MS + 10)
    const state = { conflict: window.session.conflict.value, input: window.input.locked, hellos: window.session.joined.value ? sent(window, 'hello').length : -1, opens: server.providers.length }
    window.session.conflict.value && await window.session.useTheirs()
    window.type('six ', 0)
    await window.settle(1000)

    expect([state, window.input.locked, window.keys, server.text(room())]).toEqual([{ conflict: { text: 'one two three four five Hello', notice: 'taken out' }, input: false, hellos: 1, opens: 2 }, false, [], 'six Hello'])
  })
})
