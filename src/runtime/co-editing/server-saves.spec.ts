import { afterEach, describe, expect, test, vi } from 'vitest'
import { FLUSH_MS, serverSavesFor } from './server-saves'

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
    reopen: () => {},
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

    expect(server.sent).toEqual(['flush'])
  })

  test('the first typing since the last save marks the text pending, once', () => {
    const server = saves()
    server.typed()
    server.typed()
    server.tell({ saved: { '@id': LIVE } })
    server.typed()

    expect(server.calls.map(([call]) => call)).toEqual(['pending', 'saved', 'pending'])
  })

  test('saving at once asks the server, and resolves with the resource it saved, or with false when it fails', async () => {
    const server = saves()
    const saved = server.flush()
    server.tell({ saved: { '@id': DRAFT } })
    const failed = server.flush()
    server.tell({ failed: 500 })

    expect([await saved, await failed, server.sent]).toEqual([{ '@id': DRAFT }, false, ['flush', 'flush']])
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
