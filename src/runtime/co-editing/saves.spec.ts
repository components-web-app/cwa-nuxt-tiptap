import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { freshServer } from '../../../test/utils/session-server'
import type { FakeProvider, SessionServer } from '../../../test/utils/session-server'
import { room, sessionWindow, stubPage } from '../../../test/utils/session-window'
import type { SessionWindow } from '../../../test/utils/session-window'
import { FLUSH_MS, SAVING_MS, serverSaves } from './saves'
import { closeTabSocket } from './socket'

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

const ITEM = { '@id': '/component/1', '_metadata': { version: 2 } }
const DRAFT = { '@id': '/component/1-draft', '_metadata': { version: 1 } }
const pendings = (window: SessionWindow) => window.calls.filter(([call]) => call === 'pending').length
const asked = (provider: FakeProvider) => provider.stateless.filter(payload => payload.startsWith('{"flush"'))

function heldFlushes() {
  const waiting: { provider: FakeProvider, id: string }[] = []
  server.answer.flush = (provider, id) => {
    waiting.push({ provider, id })
    return undefined
  }
  return (answer: object) => waiting.splice(0).forEach(({ provider, id }) => provider.emit('stateless', { payload: JSON.stringify({ flushed: id, ...answer }) }))
}

describe('the server\'s save reports', () => {
  test('each report reaches the saver, a failure with Retry', async () => {
    const window = await sessionWindow()

    server.raw(window.provider(), '{"saving":true}')
    server.raw(window.provider(), JSON.stringify({ saved: ITEM }))
    server.raw(window.provider(), '{"failed":503}')

    expect(window.calls).toEqual([['saving'], ['saved', ITEM], ['failed', 'The site\'s server could not save this text (503)', 'retry']])
  })

  test('a save stored and answered is never shown as unconfirmed 15 s later, while typing goes on', async () => {
    const window = await sessionWindow()
    window.type('a')
    server.raw(window.provider(), '{"saving":true}')
    server.raw(window.provider(), JSON.stringify({ saved: ITEM }))
    window.type('b')

    await window.settle(SAVING_MS)

    expect(window.calls.filter(([call]) => call === 'failed')).toEqual([])
  })

  test('a saving never answered fails after 15 s, with a Retry that asks to save', async () => {
    const window = await sessionWindow()
    server.raw(window.provider(), '{"saving":true}')
    await window.settle(SAVING_MS - 1)
    const before = window.calls.filter(([call]) => call === 'failed').length

    await window.settle(1)
    window.retries[0]!()
    await window.settle()

    expect([before, window.calls.filter(([call]) => call === 'failed'), asked(window.provider()).length]).toEqual([0, [['failed', 'This text\'s save could not be confirmed.', 'retry']], 1])
  })
})

describe('the pending marks', () => {
  test('pending once from the first unconfirmed change until the next save, then again', async () => {
    const window = await sessionWindow()
    window.type('a')
    window.type('b')
    const first = pendings(window)

    server.raw(window.provider(), JSON.stringify({ saved: ITEM }))
    window.type('c')

    expect([first, pendings(window)]).toEqual([1, 2])
  })

  test('another window joining marks nothing pending', async () => {
    const window = await sessionWindow()

    await sessionWindow()

    expect(pendings(window)).toBe(0)
  })

  test('typing from elsewhere marks each window pending, once', async () => {
    const one = await sessionWindow()
    const two = await sessionWindow()

    server.typeElsewhere(room(), 'a')
    server.typeElsewhere(room(), 'b')

    expect([pendings(one), pendings(two), one.text()]).toEqual([1, 1, 'baHello'])
  })

  test('a lock, an unlock and the load mark nothing pending', async () => {
    const window = await sessionWindow()
    const prior = server.save(room())
    server.lock(room())
    await window.settle()
    server.set(room(), 'Restored')
    server.unlock(room(), { saved: prior })
    await window.settle()

    expect([window.text(), pendings(window)]).toEqual(['Restored', 0])
  })
})

describe('saving at once', () => {
  test('flush asks the server to save even with nothing known to be waiting, and answers with the item stored', async () => {
    const window = await sessionWindow()

    const answer = window.session.flush()
    await window.settle()

    expect([await answer, asked(window.provider()).length, window.calls]).toEqual([ITEM, 1, [['saved', ITEM]]])
  })

  test.each([['no answer', undefined], ['the server can\'t save', { failed: 0 }]])('flush resolves false within 10 s with %s', async (_, reply) => {
    const window = await sessionWindow()
    server.answer.flush = (__, id) => reply && { flushed: id, ...reply }

    const answer = window.session.flush()
    await window.settle(FLUSH_MS)

    expect(await answer).toBe(false)
  })

  test('flush with no join yet waits for the next one, and asks it', async () => {
    const window = await sessionWindow()
    server.socket().drop()

    const answer = window.session.flush()
    server.socket().back()
    await window.settle()

    expect(await answer).toEqual(ITEM)
  })

  test('a second Retry while one runs joins it: one ask, answered once', async () => {
    const window = await sessionWindow()
    server.raw(window.provider(), '{"failed":500}')
    const answer = heldFlushes()

    const first = window.retries[0]!()
    const second = window.retries[0]!()
    await window.settle()
    answer({ saved: ITEM })

    expect([asked(window.provider()).length, await first, await second, window.calls.filter(([call]) => call === 'saved')]).toEqual([1, ITEM, ITEM, [['saved', ITEM]]])
  })

  test.each([['deselected', true], ['failed', false]])('Retry while %s opens the text if it must, asks the server to save, stores the answer and clears the error', async (_, deselect) => {
    const window = await sessionWindow()
    server.raw(window.provider(), '{"failed":500}')
    window.alone.value = deselect
    await window.settle()

    const answer = window.retries[0]!()
    await window.settle()

    const askers = server.providers.filter(provider => asked(provider).length)

    expect([await answer, window.calls.at(-1), askers.length, askers[0] === server.providers[0], server.open()]).toEqual([ITEM, ['saved', ITEM], 1, !deselect, deselect ? [] : [room()]])
  })

  test('the text opened only to ask the server to save still answers a lock while it waits', async () => {
    const window = await sessionWindow()
    server.raw(window.provider(), '{"failed":500}')
    window.alone.value = true
    await window.settle()
    const answer = heldFlushes()
    window.retries[0]!()
    await window.settle()
    const opened = server.providers.at(-1)!

    server.lock(room())
    await window.settle()
    answer({ saved: ITEM })

    expect([opened === server.providers[0], server.heardFrom(opened).filter(message => message.type === 'locked').length]).toEqual([false, 1])
  })

  test('a failed Retry keeps the error, and Retry works again', async () => {
    const window = await sessionWindow()
    server.raw(window.provider(), '{"failed":500}')
    server.answer.flush = (_, id) => ({ flushed: id, failed: 0 })
    const failed = await (async () => {
      const answer = window.retries[0]!()
      await window.settle()
      return answer
    })()
    const saved = window.calls.filter(([call]) => call === 'saved').length
    server.answer.flush = (_, id) => ({ flushed: id, saved: ITEM })

    const again = window.retries[0]!()
    await window.settle()

    expect([failed, saved, await again, window.calls.at(-1)]).toEqual([false, 0, ITEM, ['saved', ITEM]])
  })
})

describe('typing still waiting for the server when the window lets the text go', () => {
  test('deselected while its typing waits for the server, the session still answers a lock', async () => {
    const window = await sessionWindow()
    const provider = window.provider()
    window.type('a')
    window.alone.value = true
    await window.settle()

    server.lock(room())
    await window.settle()

    expect([provider.destroyed, server.heardFrom(provider).filter(message => message.type === 'locked').length]).toEqual([false, 1])
  })

  test('unmounted when the server answers, the draft its save made is still stored in the page, and the room is let go', async () => {
    const window = await sessionWindow()
    const provider = window.provider()
    window.type('a')
    server.raw(provider, '{"saving":true}')
    window.session.disconnect()
    const waited = provider.destroyed

    server.raw(provider, JSON.stringify({ saved: DRAFT }))

    expect([waited, window.calls.at(-1), provider.destroyed]).toEqual([false, ['saved', DRAFT], true])
  })

  test('Publish clicked before the server answers waits for the draft its save made', async () => {
    const window = await sessionWindow()
    window.type('a')
    server.raw(window.provider(), '{"saving":true}')
    window.alone.value = true
    const answer = heldFlushes()

    const flushed = window.session.flush()
    await window.settle()
    answer({ saved: DRAFT })

    expect(await flushed).toEqual(DRAFT)
  })

  test('left with typing unsaved and no answer within 10 s, the save could not be confirmed, with Retry, and the room is let go', async () => {
    const window = await sessionWindow()
    const provider = window.provider()
    window.type('a')
    window.session.disconnect()

    await window.settle(FLUSH_MS)

    expect([window.calls, provider.destroyed]).toEqual([[['pending'], ['failed', 'This text\'s save could not be confirmed.', 'retry']], true])
  })

  test('left with nothing waiting, the room is let go at once', async () => {
    const window = await sessionWindow()
    const provider = window.provider()

    window.session.disconnect()

    expect(provider.destroyed).toBe(true)
  })
})

describe('a failure the field showed, cleared', () => {
  function saves() {
    const calls: string[] = []
    const record = (call: string) => () => {
      calls.push(call)
    }
    const reporting = serverSaves({ saver: () => ({ pending: record('pending'), saving: record('saving'), saved: record('saved'), failed: record('failed') }), provider: () => undefined, reach: () => () => {} })
    return { reporting, calls }
  }

  test.each([
    ['nothing waits', () => {}, ['saved']],
    ['typing waits', (reporting: ReturnType<typeof serverSaves>) => reporting.typed(), ['pending', 'pending']],
    ['a save is out', (reporting: ReturnType<typeof serverSaves>) => reporting.heard(JSON.stringify({ saving: true })), ['saving', 'saving']],
    ['only a flush is out, whose Publish reports itself', (reporting: ReturnType<typeof serverSaves>) => void reporting.flush(), ['saved']],
  ])('shows saved only when %s, and otherwise only what still waits, never saved first', (_, given, called) => {
    const { reporting, calls } = saves()
    given(reporting)

    reporting.cleared()

    expect(calls).toEqual(called)
  })
})
