import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { freshServer } from '../../../test/utils/session-server'
import type { SessionServer } from '../../../test/utils/session-server'
import { room, sessionWindow, stubPage } from '../../../test/utils/session-window'
import type { SessionWindow } from '../../../test/utils/session-window'
import { closeTabSocket } from './socket'
import { HELLO_MS, JOIN_MS } from './text-session'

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

describe('keys held through Keep mine\'s own lock after a take-out of an unconfirmed window', () => {
  test('go in once at its unlock, with no second conflict, nothing locked, and typing after reaching the room', async () => {
    const { window } = await takenOutWhileAway()
    const shown = window.session.conflict.value?.text
    await window.session.keepMine()
    await window.settle()
    const { opId } = sent(window, 'start').at(-1) as { opId: string }
    server.lock(room(), opId)
    await window.settle()
    window.type('six ', 0)
    const held = [...window.keys]
    server.set(room(), shown!)
    server.unlock(room(), { opId, saved: server.save(room()), notice: 'Ann kept their version' })
    await window.settle()
    const state = { conflict: window.session.conflict.value, keeping: window.session.keeping.value, locked: window.session.locked.value, input: window.input.locked, popovers: window.calls.filter(([call]) => call === 'conflict').length }

    window.type('seven ', 0)
    await window.settle(1000)

    expect([held, state, server.text(room())]).toEqual([
      ['six '],
      { conflict: undefined, keeping: false, locked: false, input: false, popovers: 1 },
      'seven six one two three four five Hello',
    ])
  })
})

describe('a Keep mine whose lock doesn\'t come', () => {
  test('is given up after 10 s: the window tells the owner it is done with it, the conflict comes back, nothing says it waits, and its lock and unlock coming later change nothing', async () => {
    const { window } = await takenOutWhileAway()
    const shown = window.session.conflict.value
    await window.session.keepMine()
    await window.settle()
    const { opId } = sent(window, 'start').at(-1) as { opId: string }

    await window.settle(9999)
    const before = { done: sent(window, 'done').length, keeping: window.session.keeping.value }
    await window.settle(1)
    const after = { done: sent(window, 'done'), conflict: window.session.conflict.value, keeping: window.session.keeping.value, ladder: window.session.ladder.value }
    server.lock(room(), opId)
    await window.settle()
    server.unlock(room(), { opId, saved: server.save(room()), changed: false })
    await window.settle()

    expect([before, after, window.session.conflict.value, window.calls.filter(([call]) => call === 'conflict').length]).toEqual([
      { done: 0, keeping: true },
      { done: [{ type: 'done', opId, ok: false }], conflict: { ...shown, unkept: true }, keeping: false, ladder: undefined },
      { ...shown, unkept: true },
      2,
    ])
  })

  test('given up, its late lock, its unlock that changes nothing and its fail as done leave the one message that came back', async () => {
    const { window } = await takenOutWhileAway()
    const shown = window.session.conflict.value
    await window.session.keepMine()
    await window.settle()
    const { opId } = sent(window, 'start').at(-1) as { opId: string }
    await window.settle(10_000)

    server.lock(room(), opId)
    await window.settle()
    server.unlock(room(), { opId, saved: server.save(room()), changed: false })
    server.tell(room(), { type: 'fail', opId, reason: 'done' })
    await window.settle()

    expect([window.session.conflict.value, window.session.keeping.value, window.session.locked.value, window.calls.filter(([call]) => call === 'conflict').length, sent(window, 'start').length]).toEqual([{ ...shown, unkept: true }, false, false, 2, 1])
  })

  test('refused by the owner is not given up later', async () => {
    const { window } = await takenOutWhileAway()
    await window.session.keepMine()
    await window.settle()
    const { opId } = sent(window, 'start').at(-1) as { opId: string }

    server.tell(room(), { type: 'fail', opId, reason: 'refused' })
    await window.settle(20_000)

    expect([sent(window, 'done').length, window.calls.filter(([call]) => call === 'conflict').length, window.session.conflict.value?.unkept]).toEqual([0, 2, undefined])
  })

  test('failed by the owner as late brings the conflict back saying the version wasn\'t kept', async () => {
    const { window } = await takenOutWhileAway()
    const shown = window.session.conflict.value
    await window.session.keepMine()
    await window.settle()
    const { opId } = sent(window, 'start').at(-1) as { opId: string }

    server.tell(room(), { type: 'fail', opId, reason: 'late' })
    await window.settle()

    expect([window.session.conflict.value, window.session.keeping.value]).toEqual([{ ...shown, unkept: true }, false])
  })

  test('within 10 s is not given up', async () => {
    const { window } = await takenOutWhileAway()
    const shown = window.session.conflict.value?.text
    await window.session.keepMine()
    await window.settle()
    const { opId } = sent(window, 'start').at(-1) as { opId: string }

    await window.settle(9000)
    server.lock(room(), opId)
    await window.settle(5000)
    const locked = { done: sent(window, 'done').length, conflict: window.session.conflict.value, keeping: window.session.keeping.value }
    server.set(room(), shown!)
    server.unlock(room(), { opId, saved: server.save(room()) })
    await window.settle()

    expect([locked, window.session.conflict.value, window.session.keeping.value, server.text(room())]).toEqual([
      { done: 0, conflict: undefined, keeping: true },
      undefined,
      false,
      'one two three four five Hello',
    ])
  })
})

describe('Keep mine after the rejoin\'s take-out, the owner never answering the rejoin', () => {
  test('the conflict decided without a hello, then Keep mine and keys typed: past 20 s the join is ended and joined again, the conflict comes back with its words, nothing says it waits, and the keys go in once', async () => {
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
    server.answer.hello = () => undefined
    await window.settle(6000)
    server.releaseIds()
    await window.settle(HELLO_MS + 10)
    const shown = window.session.conflict.value
    const stuck = window.join()
    await window.session.keepMine()
    await window.settle()
    window.type('six ', 0)
    const held = [...window.keys]
    server.answer.hello = hello

    await window.settle(2 * JOIN_MS)
    const after = { ended: stuck.ended, rejoined: window.join() !== stuck, conflict: window.session.conflict.value?.text, keeping: window.session.keeping.value, ladder: window.session.ladder.value, unreachable: window.session.unreachable.value, input: window.input.locked }
    window.session.useTheirs()
    await window.settle()

    expect([shown, held, after, window.keys, server.text(room())]).toEqual([
      { text: 'one two three four five Hello' },
      ['six '],
      { ended: true, rejoined: true, conflict: 'one two three four five Hello', keeping: false, ladder: undefined, unreachable: false, input: false },
      [],
      'six Hello',
    ])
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
