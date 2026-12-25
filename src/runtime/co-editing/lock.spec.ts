import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { fakeRelay as relay } from '../../../test/utils/fake-relay'
import { connected, room, siteRoom } from '../../../test/utils/connected-window'
import { LOCK_EXPIRES_MS, LOCKED_WITHIN_MS } from './lock'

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

const lockedHeard = () => relay.heard(room(0)).filter(message => message.type === 'locked')

describe('a window while an operation locks its room', () => {
  test('a window sends its typing, then `locked`', async () => {
    const window = await connected()
    const atLocked: string[] = []
    relay.answer.window = (_, message) => message.type === 'locked' && atLocked.push(relay.text(room(0)))

    window.type('typed ')
    relay.lock(room(0), 'op-1')
    await window.settle()

    expect([atLocked, window.connection.lock.value]).toEqual([['typed Hello'], { opId: 'op-1', typist: false }])
  })

  test('a window sends `locked` only once synced with nothing unsent, within the 1.5 s', async () => {
    const late = await connected()
    late.provider().offline = true
    late.type('a')
    relay.lock(room(0), 'op-1')
    await late.settle(LOCKED_WITHIN_MS - 1)
    const before = lockedHeard().length
    late.provider().resume()
    await late.settle()
    const resumed = lockedHeard().length
    relay.reset()
    relay.seeds[room(0)] = '<p>Hello</p>'

    const never = await connected()
    never.provider().offline = true
    never.type('a')
    relay.lock(room(0), 'op-2')
    await never.settle(LOCKED_WITHIN_MS)
    never.provider().resume()
    await never.settle()

    expect([before, resumed, lockedHeard().length, relay.text(room(0))]).toEqual([0, 1, 0, 'aHello'])
  })

  test('a renewal of the same lock sends `locked` only once', async () => {
    const window = await connected()

    relay.lock(room(0), 'op-1')
    await window.settle(5000)
    relay.lock(room(0), 'op-1')
    await window.settle()

    expect(lockedHeard()).toEqual([{ type: 'locked', opId: 'op-1' }])
  })

  test('after a same-room unlock, a window with unsynced changes calls `forceSync()`, and a synced one does not', async () => {
    const synced = await connected()
    relay.lock(room(0), 'op-1')
    await synced.settle()
    relay.unlock(room(0), { opId: 'op-1', epoch: 0, base: relay.save(room(0)) })
    const syncedForced = synced.provider().forceSyncs
    synced.connection.disconnect()

    const behind = await connected()
    relay.lock(room(0), 'op-2')
    await behind.settle()
    behind.provider().offline = true
    behind.type('a')
    relay.unlock(room(0), { opId: 'op-2', epoch: 0, base: relay.save(room(0)) })

    expect([syncedForced, behind.provider().forceSyncs, behind.connection.lock.value, behind.connection.shared.value?.epoch]).toEqual([0, 1, undefined, 0])
  })

  test('after its own lock expiry, 20 s after the last renewal, a window unlocks, asks its relay to `resync` and calls `forceSync()`', async () => {
    const window = await connected()
    relay.lock(room(0), 'op-1')
    await window.settle(15_000)
    relay.lock(room(0), 'op-1')
    await window.settle(LOCK_EXPIRES_MS - 1)
    const before = [window.connection.lock.value?.opId, window.provider().forceSyncs]

    await window.settle(1)

    expect([before, window.connection.lock.value, window.provider().forceSyncs, relay.heard(room(0)).at(-1)]).toEqual([['op-1', 0], undefined, 1, { type: 'resync', room: siteRoom(0) }])
  })

  test('the handoff typist\'s lock is marked as its own, so its window holds keys but does not look read-only', async () => {
    const window = await connected({ handoff: true })

    window.type('a')
    window.type('b')
    await window.settle()
    const started = relay.heard(room(0)).filter(message => message.type === 'start')
    const opId = (started[0] as { opId: string }).opId
    relay.lock(room(0), opId)
    const own = window.connection.lock.value
    relay.unlock(room(0), { opId, epoch: 0, base: relay.save(room(0)) })
    relay.lock(room(0), 'op-other')

    expect([started.map(message => (message as { op: unknown }).op), own, window.connection.lock.value]).toEqual([[{ kind: 'handoff', room: siteRoom(0) }], { opId, typist: true }, { opId: 'op-other', typist: false }])
  })

  test('typing another window sent before its `locked` reaches this one while locked', async () => {
    const window = await connected()
    relay.lock(room(0), 'op-1')
    await window.settle()

    relay.typeElsewhere(room(0), 'theirs ')

    expect([window.text(), window.connection.lock.value?.opId]).toEqual(['theirs Hello', 'op-1'])
  })

  test.each([
    ['a lock with no id', '{"type":"lock","until":5}'],
    ['an unlock with a broken base', '{"type":"unlock","opId":"op-1","epoch":3,"base":"%%"}'],
    ['a moved with a negative epoch', '{"type":"moved","epoch":-1}'],
    ['an ended with no name', '{"type":"ended"}'],
    ['a cut, which no window is sent', '{"type":"cut","opId":"op-1","conns":["c"]}'],
    ['no JSON at all', 'lock'],
  ])('%s changes nothing', async (_, payload) => {
    const window = await connected()
    relay.lock(room(0), 'op-1')
    await window.settle()
    const shared = window.connection.shared.value

    relay.raw(room(0), payload)
    await window.settle()

    expect([window.connection.shared.value === shared, window.connection.lock.value?.opId, window.connection.ended.value, window.connection.conflict.value]).toEqual([true, 'op-1', undefined, undefined])
  })
})
