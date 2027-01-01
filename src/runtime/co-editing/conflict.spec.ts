import { afterEach, describe, expect, test, vi } from 'vitest'
import * as Y from 'yjs'
import { useConflict } from './conflict'
import { LATE } from './protocol'
import type { Messages } from './protocol'

afterEach(() => {
  vi.useRealTimers()
})

function conflicts() {
  const sent: Messages['fromWindow'][] = []
  const opened = useConflict({
    saver: () => ({ conflict: () => {}, resolved: () => {}, failed: () => {}, saved: () => {} }),
    room: () => ({ name: 'site:/c/1#html@0', seen: () => new Uint8Array(), send: message => sent.push(message) }),
    ops: () => undefined,
    bare: words => words,
    rework: () => undefined,
    copy: () => {},
    tookTheirs: () => {},
    started: () => {},
    settled: () => {},
    cleared: () => {},
  })
  const opIds = () => sent.flatMap(message => message.type === 'start' ? [message.opId] : [])
  return { ...opened, opIds }
}

describe('the conflict message', () => {
  test('a "not kept" message that waits while another Keep mine settles offers only Copy and Use theirs, and no longer says to choose again', async () => {
    vi.useFakeTimers()
    const session = conflicts()
    session.show({ text: 'first' }, new Y.Doc())
    await session.keepMine()
    session.show({ text: 'second' }, new Y.Doc())
    await session.keepMine()
    session.show({ text: 'third' }, new Y.Doc())
    const [first, second] = session.opIds()
    session.failed(first!, undefined, LATE)
    session.unlocked(second!, 'second')
    session.useTheirs()

    expect(session.conflict.value).toEqual({ text: 'first', keepless: true })
  })
})
