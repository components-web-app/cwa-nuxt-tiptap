import { afterEach, describe, expect, test, vi } from 'vitest'
import { FLUSH_MS, MOVED_MS, SAVING_MS, serverSavesFor } from './server-saves'

const LIVE = '/component/html_contents/1'
const DRAFT = '/component/html_contents/1-draft'

afterEach(() => vi.useRealTimers())

function saves(options: { shared?: boolean, stored?: Record<string, unknown> } = {}) {
  const calls: unknown[][] = []
  const sent: string[] = []
  let retry: (() => void) | undefined
  const saver = {
    pending: () => calls.push(['pending']),
    saving: () => calls.push(['saving']),
    saved: (resource?: unknown) => calls.push(['saved', resource]),
    failed: (message: string, again?: () => void) => {
      retry = again
      calls.push(['failed', message])
    },
  }
  const provider = { sendStateless: (payload: string) => sent.push(payload) }
  const server = serverSavesFor({
    iri: () => LIVE,
    saver: () => saver,
    provider: () => options.shared === false ? undefined : provider,
    stored: () => options.stored as never,
    store: () => {},
    draftOf: () => undefined,
    reopen: async () => false,
  })
  const tell = (message: unknown) => server.heard(JSON.stringify(message))
  return { ...server, calls, sent, tell, retry: () => retry?.() }
}

describe('the site\'s server saving a shared text', () => {
  test('each reply it sends reaches the saver', () => {
    const server = saves()

    server.tell({ saving: true })
    server.tell({ saved: { '@id': LIVE } })
    server.tell({ failed: 500 })

    expect(server.calls).toEqual([['saving'], ['saved', { '@id': LIVE }], ['failed', 'The site\'s server could not save this text (500)']])
  })

  test('a save to a new draft is where the text saves to next, until a save lands on the text\'s own resource again', () => {
    const server = saves()
    server.tell({ saved: { '@id': DRAFT } })
    const savedTo = [server.savedTo.value]

    server.tell({ saved: { '@id': LIVE } })

    expect([...savedTo, server.savedTo.value]).toEqual([DRAFT, undefined])
  })

  test('a failed save offers Retry, which asks the server to save again', () => {
    const server = saves()
    server.tell({ failed: 503 })

    server.retry()

    expect(server.sent).toEqual([expect.stringMatching(/^{"flush":"[^"]+"}$/)])
  })

  test('the first typing since the last save marks the text pending, once', () => {
    const server = saves()
    server.typed()
    server.typed()
    server.tell({ saved: { '@id': LIVE } })
    server.typed()

    expect(server.calls.map(([call]) => call)).toEqual(['pending', 'saved', 'pending'])
  })

  test('saving at once is not answered by a save that started before it, only by the answer to its own ask, which holds the later typing', async () => {
    const server = saves()
    server.tell({ saving: true })
    server.typed()
    let settled: unknown = 'waiting'
    server.flush().then(resource => settled = resource)
    const { flush: id } = JSON.parse(server.sent.at(-1)!)
    server.tell({ saved: { '@id': DRAFT, 'html': 'older' } })
    await Promise.resolve()
    const before = settled
    server.tell({ flushed: 'another', saved: { '@id': DRAFT, 'html': 'not ours' } })
    server.tell({ flushed: id, saved: { '@id': DRAFT, 'html': 'later' } })
    await Promise.resolve()

    expect([before, settled]).toEqual(['waiting', { '@id': DRAFT, 'html': 'later' }])
  })

  test('saving at once with nothing new resolves with the stored item the server answers with', async () => {
    const server = saves()
    const flushed = server.flush()
    server.tell({ flushed: JSON.parse(server.sent.at(-1)!).flush, saved: { '@id': LIVE } })

    expect(await flushed).toEqual({ '@id': LIVE })
  })

  test('saving at once resolves false when its save fails', async () => {
    const server = saves()
    const flushed = server.flush()
    server.tell({ flushed: JSON.parse(server.sent.at(-1)!).flush, failed: 500 })

    expect(await flushed).toBe(false)
  })

  test('saving at once gives up with false after 10 seconds, or when the editor stops waiting', async () => {
    vi.useFakeTimers()
    const server = saves()
    const late = server.flush()
    vi.advanceTimersByTime(FLUSH_MS - 1)
    const settled = await Promise.race([late, Promise.resolve('waiting')])
    vi.advanceTimersByTime(1)
    const stopped = server.flush()
    server.stopWaiting()

    expect([FLUSH_MS, settled, await late, await stopped]).toEqual([10_000, 'waiting', false, false])
  })

  test('saving at once, when the text is not shared, resolves at once with the stored resource, or false', async () => {
    const stored = saves({ shared: false, stored: { '@id': LIVE } })
    const none = saves({ shared: false })

    expect([await stored.flush(), await none.flush(), stored.sent]).toEqual([{ '@id': LIVE }, false, []])
  })
})

describe('a save another window\'s server reports', () => {
  test('a saving heard is ended as saved 2 seconds after the text names a newer stored version, as when another server saved it and its answer never came', () => {
    vi.useFakeTimers()
    const server = saves()
    server.tell({ saving: true })
    server.storedMoved()
    vi.advanceTimersByTime(MOVED_MS - 1)
    const before = [...server.calls]
    vi.advanceTimersByTime(1)
    vi.advanceTimersByTime(SAVING_MS)

    expect([before, server.calls, server.saving()]).toEqual([[['saving']], [['saving'], ['saved', undefined]], false])
  })

  test('a saving ended by its answer after the text named a newer stored version is never failed later, while typing goes on', () => {
    vi.useFakeTimers()
    const server = saves()
    server.tell({ saving: true })
    server.storedMoved()
    server.tell({ saved: { '@id': LIVE } })
    server.typed()
    vi.advanceTimersByTime(SAVING_MS)

    expect(server.calls).toEqual([['saving'], ['saved', { '@id': LIVE }], ['pending']])
  })

  test('a saving whose own answer follows the text naming a newer stored version is ended once, by that answer', () => {
    vi.useFakeTimers()
    const server = saves()
    server.tell({ saving: true })
    server.storedMoved()
    server.tell({ saved: { '@id': LIVE } })
    vi.advanceTimersByTime(SAVING_MS)

    expect(server.calls).toEqual([['saving'], ['saved', { '@id': LIVE }]])
  })

  test('the text naming a newer stored version with no saving heard changes nothing', () => {
    const server = saves()

    server.storedMoved()

    expect(server.calls).toEqual([])
  })

  test('a saving heard and never ended is failed after 15 seconds, with a Retry that asks to save', () => {
    vi.useFakeTimers()
    const server = saves()
    server.tell({ saving: true })
    vi.advanceTimersByTime(SAVING_MS - 1)
    const before = [...server.calls]
    vi.advanceTimersByTime(1)
    server.retry()

    expect([before, server.calls, server.saving(), server.sent.length]).toEqual([[['saving']], [['saving'], ['failed', 'This text\'s save could not be confirmed.']], false, 1])
  })

  test('a saving ended by its saved is never failed later', () => {
    vi.useFakeTimers()
    const server = saves()
    server.tell({ saving: true })
    server.tell({ saved: { '@id': LIVE } })
    vi.advanceTimersByTime(SAVING_MS)

    expect(server.calls).toEqual([['saving'], ['saved', { '@id': LIVE }]])
  })
})
