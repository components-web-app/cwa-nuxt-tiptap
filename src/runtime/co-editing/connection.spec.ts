import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { fakeRelay as relay } from '../../../test/utils/fake-relay'
import { connected, DRAFT, DRAFT_TEXT, LIVE, room, TEXT } from '../../../test/utils/connected-window'
import { ENDED_MESSAGE, JOIN_MS, RELOAD_AFTER_MS, UNREACHABLE_MESSAGE } from './connection'
import { FLUSH_MS } from './server-saves'
import { LOCK_EXPIRES_MS } from './lock'

vi.mock('@hocuspocus/provider', async () => (await import('../../../test/utils/fake-relay')).fakeRelay.hocuspocus)
vi.mock('./socket', async importOriginal => (await import('../../../test/utils/fake-relay')).fakeRelay.tabbed(await importOriginal<typeof import('./socket')>()))

beforeEach(() => {
  vi.useFakeTimers()
  relay.seeds[room(0)] = '<p>Hello</p>'
})

afterEach(() => {
  relay.reset()
  vi.useRealTimers()
})

const pendings = (calls: unknown[][]) => calls.filter(([call]) => call === 'pending').length

async function switched(window: Awaited<ReturnType<typeof connected>>, epoch = 1, to?: string) {
  relay.lock(room(epoch - 1), `op-${epoch}`)
  await window.settle()
  relay.unlock(room(epoch - 1), { opId: `op-${epoch}`, epoch, base: relay.save(room(epoch - 1)), ...to && { name: to } })
  await window.settle()
}

describe('rebuilding the room', () => {
  test('each new room opens with a new Y.Doc, and the editor is built again on it once synced', async () => {
    const window = await connected()
    const first = window.connection.shared.value!

    await switched(window)

    expect([window.connection.shared.value!.doc === first.doc, first.doc.isDestroyed, (first.provider as unknown as { destroyed: boolean }).destroyed, window.builds.map(shared => shared.doc === window.doc()), relay.open()]).toEqual([false, true, true, [false, true], [room(1)]])
  })

  test('a window whose epoch moved with nothing unsaved just switches, and its tab opens that epoch next', async () => {
    const window = await connected()

    relay.moved(room(0), 3)
    await window.settle()
    const after = [window.connection.shared.value?.epoch, window.connection.conflict.value]
    window.connection.disconnect()
    window.connection.connect(false)
    await window.settle()

    expect([after, window.connection.shared.value?.room]).toEqual([[3, undefined], `${location.host}${room(3)}`])
  })

  test('a `moved` reaching a window with unsaved typing shows the message, as it carries no base', async () => {
    const window = await connected()
    window.type('mine ')
    await window.settle()

    relay.moved(room(0), 1)
    await window.settle()

    expect([window.connection.shared.value?.epoch, window.connection.conflict.value?.text]).toEqual([1, 'mine Hello'])
  })

  test('a `moved` reaching a window whose typing the server reported saved just switches', async () => {
    const window = await connected()
    window.type('mine ')
    await window.settle()
    window.provider().emit('stateless', { payload: JSON.stringify({ saved: { '@id': LIVE } }) })

    relay.moved(room(0), 1)
    await window.settle()

    expect([window.connection.shared.value?.epoch, window.connection.conflict.value]).toEqual([1, undefined])
  })

  test('a dropped socket keeps the editor, and reconnecting to the same room merges', async () => {
    const window = await connected()
    const shared = window.connection.shared.value
    window.provider().offline = true
    window.type('offline ')
    window.provider().emit('close', { event: { code: 1006, reason: '' } })
    relay.typeElsewhere(room(0), ' theirs', 5)

    window.provider().resume()
    await window.settle()

    expect([window.connection.shared.value === shared, window.builds.length, relay.text(room(0))]).toEqual([true, 1, 'offline Hello theirs'])
  })

  test('an expired window resyncs, then moves when its relay says the epoch moved', async () => {
    const window = await connected()
    relay.lock(room(0), 'op-1')
    await window.settle(LOCK_EXPIRES_MS)
    const resynced = relay.heard(room(0)).at(-1)?.type

    relay.moved(room(0), 1)
    await window.settle()

    expect([resynced, window.connection.lock.value, window.connection.shared.value?.epoch]).toEqual(['resync', undefined, 1])
  })

  test('the seed and the unlock never mark the text unsaved', async () => {
    const window = await connected()

    await switched(window)
    relay.seedRoom(room(2), room(1), '<p>Restored</p>')
    await switched(window, 2)

    expect([window.text(), pendings(window.calls)]).toEqual(['Restored', 0])
  })

  test('another window\'s typing marks this one unsaved once', async () => {
    const window = await connected()

    relay.typeElsewhere(room(0), 'a')
    relay.typeElsewhere(room(0), 'b')

    expect([window.text(), pendings(window.calls)]).toEqual(['baHello', 1])
  })

  test('a window joining during a lock waits for the unlock to be built', async () => {
    relay.holdJoins(room(0))
    const window = await connected()
    await window.settle(1000)
    const waiting = window.builds.length

    relay.releaseJoins(room(0))
    await window.settle()

    expect([waiting, window.builds.length]).toEqual([0, 1])
  })

  test('plain typing never shows the loader or locks, however long offline', async () => {
    const window = await connected()
    window.provider().offline = true

    for (let second = 0; second < 60; second++) {
      window.type('a')
      await window.settle(1000)
    }

    expect([window.connection.ladder.value, window.connection.lock.value, window.provider().unsyncedChanges]).toEqual(['none', undefined, 60])
  })

  test('a window locked past 8 s shows "Waiting for the server…" until the unlock', async () => {
    const window = await connected()
    relay.lock(room(0), 'op-1')
    await window.settle(2000)
    const loader = window.connection.ladder.value
    await window.settle(6000)
    const waiting = window.connection.ladder.value

    relay.unlock(room(0), { opId: 'op-1', epoch: 0, base: relay.save(room(0)) })

    expect([loader, waiting, window.connection.ladder.value]).toEqual(['loader', 'waiting', 'none'])
  })
})

describe('joining a room', () => {
  test('a room whose join gets no answer in 10 s joins again, and syncs then', async () => {
    relay.dropJoins(room(0), 1)
    const window = await connected()
    await window.settle(JOIN_MS - 1)
    const before = [window.builds.length, window.provider().joins]

    await window.settle(1)

    expect([before, [window.builds.length, window.provider().joins], window.calls.filter(([call]) => call === 'failed')]).toEqual([[0, 1], [1, 2], []])
  })

  test('a room still not synced after two tries says the server can\'t be reached, with Reload, and builds no editor', async () => {
    relay.dropJoins(room(0), 2)
    const window = await connected()
    await window.settle(2 * JOIN_MS - 1)
    const before = window.connection.unreachable.value

    await window.settle(1)

    expect([before, window.connection.unreachable.value, window.calls.filter(([call]) => call === 'failed'), window.builds.length]).toEqual([false, true, [['failed', UNREACHABLE_MESSAGE]], 0])
  })

  test('a room that syncs in time joins only once', async () => {
    const window = await connected()

    await window.settle(3 * JOIN_MS)

    expect([window.provider().joins, window.builds.length, window.connection.unreachable.value, window.connection.ladder.value]).toEqual([1, 1, false, 'none'])
  })

  test('a window moved on while its join waits leaves no loader or message once the next room syncs', async () => {
    relay.dropJoins(room(0), 5)
    const window = await connected()
    relay.unlock(room(0), { opId: 'op-1', epoch: 1, base: relay.save(room(0)) })
    await window.settle()

    await window.settle(3 * JOIN_MS)

    expect([window.connection.holding.value, window.builds.length, window.connection.ladder.value, window.connection.unreachable.value, window.calls.filter(([call]) => call === 'failed')]).toEqual([TEXT, 1, 'none', false, []])
  })

  test('a slow room never covers a conflict message the move carried into it', async () => {
    const window = await connected()
    window.type('mine ')
    relay.dropJoins(room(1), 5)
    relay.moved(room(0), 1)
    await window.settle()

    await window.settle(3 * JOIN_MS)

    expect([window.connection.conflict.value?.text, window.calls.filter(([call]) => call === 'failed' || call === 'resolved')]).toEqual(['mine Hello', []])
  })

  test('a built window whose socket comes back and resyncs slowly never shows the loader or the message', async () => {
    const window = await connected()
    window.provider().synced = false
    window.provider().emit('status', { status: 'connected' })

    await window.settle(3 * JOIN_MS)

    expect([window.connection.ladder.value, window.connection.unreachable.value, window.calls.filter(([call]) => call === 'failed')]).toEqual(['none', false, []])
  })

  test('a socket that drops while a join waits stops the deadline until it is back', async () => {
    relay.holdJoins(room(0))
    const window = await connected()
    await window.settle(JOIN_MS - 1)
    relay.socket.status = 'disconnected'
    window.provider().emit('status', { status: 'disconnected' })
    await window.settle(3 * JOIN_MS)
    const offline = [window.provider().joins, window.connection.unreachable.value, window.connection.ladder.value]
    relay.socket.status = 'connected'
    window.provider().emit('status', { status: 'connected' })

    await window.settle(JOIN_MS)

    expect([offline, window.provider().joins]).toEqual([[1, false, 'none'], 2])
  })

  test('a join while the tab\'s socket is down never counts toward the deadline', async () => {
    relay.holdJoins(room(0))
    relay.socket.status = 'disconnected'
    const window = await connected()

    await window.settle(3 * JOIN_MS)

    expect([window.provider().joins, window.connection.unreachable.value, window.connection.ladder.value]).toEqual([1, false, 'none'])
  })
})

describe('following a move, and ended', () => {
  test('a window follows the unlock\'s name before its page moves, and the page moving after changes nothing', async () => {
    relay.seeds[room(0, DRAFT_TEXT)] = '<p>Hello</p>'
    const window = await connected()

    await switched(window, 1, DRAFT)
    const followed = [window.connection.holding.value, window.connection.savesTo.value, window.connection.shared.value?.epoch]
    window.page.value = DRAFT_TEXT
    window.connection.follow()
    await window.settle()

    expect([followed, window.builds.length, relay.open()]).toEqual([[DRAFT_TEXT, DRAFT, 1], 2, [room(1, DRAFT_TEXT)]])
  })

  test('a window with nothing unsaved follows its page\'s IRI before any unlock names it', async () => {
    const window = await connected()

    window.page.value = DRAFT_TEXT
    window.connection.follow()
    await window.settle()

    expect([window.connection.holding.value, relay.open()]).toEqual([DRAFT_TEXT, [room(0, DRAFT_TEXT)]])
  })

  test('a window with unsaved typing stays in its room when the page moves, until the server names where it goes', async () => {
    const window = await connected()
    window.type('mine ')
    await window.settle()

    window.page.value = DRAFT_TEXT
    window.connection.follow()
    await window.settle()

    expect([window.connection.holding.value, relay.open()]).toEqual([`${LIVE}#html`, [room(0)]])
  })

  test('after `ended` the window lets the room go and waits read-only, and offers Reload after 10 s', async () => {
    const window = await connected()

    relay.ended(room(0), LIVE)
    await window.settle(RELOAD_AFTER_MS - 1)
    const before = [window.connection.shared.value, window.connection.ended.value, window.connection.reload.value, window.calls.at(-1)]
    await window.settle(1)

    expect([before, window.connection.reload.value, relay.open()]).toEqual([[undefined, `${LIVE}#html`, false, ['failed', ENDED_MESSAGE]], true, []])
  })

  test('a window ended with unsaved words shows them in the message with Copy only, never dropping them silently, and one with nothing unsaved shows none', async () => {
    const typed = await connected()
    typed.type('mine ')
    await typed.settle()
    relay.ended(room(0), LIVE)
    await typed.settle()
    const shown = typed.connection.conflict.value
    const answer = [shown?.text, shown?.copyOnly, typed.calls.some(([call]) => call === 'conflict')]
    typed.connection.disconnect()
    relay.reset()
    relay.seeds[room(0)] = '<p>Hello</p>'
    const quiet = await connected()
    relay.ended(room(0), LIVE)
    await quiet.settle()

    expect([answer, quiet.connection.conflict.value]).toEqual([['mine Hello', true, false], undefined])
  })

  test('a window that got `ended` never rejoins on a timer, only when its page moves', async () => {
    const window = await connected()
    relay.ended(room(0), LIVE)
    await window.settle(120_000)
    const waited = relay.open()

    window.page.value = DRAFT_TEXT
    window.connection.follow()
    await window.settle()

    expect([waited, relay.open(), window.connection.ended.value, window.connection.reload.value]).toEqual([[], [room(0, DRAFT_TEXT)], undefined, false])
  })
})

describe('a save still in flight', () => {
  test('a save still to be answered when it disconnects keeps the room until the server answers it, or 10 seconds', async () => {
    const answered = await connected()
    answered.provider().emit('stateless', { payload: '{"saving":true}' })
    const kept = answered.provider()
    answered.connection.disconnect()
    const before = kept.destroyed
    kept.emit('stateless', { payload: '{"failed":500}' })
    const afterAnswer = kept.destroyed

    const silent = await connected()
    silent.provider().emit('stateless', { payload: '{"saving":true}' })
    const quiet = silent.provider()
    silent.connection.disconnect()
    await silent.settle(FLUSH_MS - 1)
    const beforeTimeout = quiet.destroyed
    await silent.settle(1)

    expect([before, afterAnswer, beforeTimeout, quiet.destroyed]).toEqual([false, true, false, true])
  })

  test('a retry with no room held opens it to ask the server to save once synced, and lets it go after 10 seconds with no answer', async () => {
    const window = await connected()
    window.connection.disconnect()
    relay.answer.stateless = () => {}

    window.connection.retry()
    await window.settle(FLUSH_MS - 1)
    const asked = relay.providers(room(0)).flatMap(provider => provider.stateless)
    await window.settle(1)

    expect([asked, relay.open(), window.builds.length]).toEqual([[expect.stringMatching(/^{"flush":"[^"]+"}$/)], [], 1])
  })

  test('left with typing unsaved and no answer within 10 seconds, the save could not be confirmed, with Retry', async () => {
    const window = await connected()
    window.type('a')
    window.connection.disconnect()
    await window.settle(FLUSH_MS)

    expect([window.calls, window.saves.failing.value]).toEqual([[['pending'], ['failed', 'This text\'s save could not be confirmed.']], true])
  })
})
