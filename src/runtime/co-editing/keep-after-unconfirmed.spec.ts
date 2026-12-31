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
