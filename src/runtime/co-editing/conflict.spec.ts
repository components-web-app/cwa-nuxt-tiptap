import { afterEach, describe, expect, test, vi } from 'vitest'
import * as Y from 'yjs'
import { useConflict } from './conflict'
import { LATE } from './protocol'
import { REFUSED_MESSAGE } from './text-session'
import type { Messages } from './protocol'

afterEach(() => {
  vi.useRealTimers()
})

function conflicts() {
  const sent: Messages['fromWindow'][] = []
  const field = { status: undefined as string | undefined }
  const opened = useConflict({
    saver: () => ({ conflict: () => {}, resolved: () => {}, failed: (message: string) => field.status = message, saved: () => field.status = undefined }),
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
  return { ...opened, opIds, field }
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

  test('a refused message that waited behind a Keep mine keeps asking to sign in again', async () => {
    vi.useFakeTimers()
    const session = conflicts()
    session.show({ text: 'first' }, new Y.Doc())
    await session.keepMine()
    session.show({ text: 'second' }, new Y.Doc())
    session.show({ text: 'refused', copyOnly: true }, new Y.Doc())
    session.field.status = REFUSED_MESSAGE
    vi.advanceTimersByTime(10_000)

    session.useTheirs()

    expect([session.conflict.value, session.field.status]).toEqual([{ text: 'refused', copyOnly: true }, REFUSED_MESSAGE])
  })
})
