import { describe, expect, test } from 'vitest'
import type { Messages } from '../../co-editing/protocol'
import { createOpEntry, readOpRequest } from './entry'
import type { EntryBody, EntryRelay } from './entry'
import { createFakeRedis } from '../../../../test/utils/fake-redis'
import { createFakeClock } from '../../../../test/utils/fake-clock'
import { LIVE, restore } from '../../../../test/utils/ops-core'
import { deferred } from '../../../../test/utils/deferred'

const text = { site: 'site.test', iri: LIVE, field: 'html' }

function entryOn(entering: (log: unknown[]) => Promise<unknown> = async () => {}) {
  const clock = createFakeClock(createFakeRedis())
  const log: unknown[] = []
  const relay: EntryRelay = {
    join: async (joining) => {
      log.push(['join', joining])
      await entering(log)
    },
    heard: (id, message) => void log.push(['heard', id, message]),
    leave: id => void log.push(['leave', id]),
  }
  let made = 0
  const entry = createOpEntry({ relay, clock, newId: () => `entry-${++made}` })
  const send = (body: EntryBody, closed: Promise<unknown> = new Promise(() => {})) => {
    let answer: unknown
    entry.handle({ text, iri: LIVE, cookie: 'admin', user: '/_api/users/admin', body, closed }).then(result => answer = result)
    return () => answer
  }
  const tell = (conn: string, message: Messages['toWindow']) => entry.tell(conn, message)
  return { clock, log, send, tell }
}

describe('the entry route', () => {
  test('a start is a connection of its own on the relay, named by the room of the gen it gives, and answered at `go`', async () => {
    const { clock, log, send, tell } = entryOn()
    const started = send({ type: 'start', opId: 'op-1', op: restore(), gen: 2 })
    await clock.advance(0)
    tell('entry-1', { type: 'go', opId: 'op-1' })
    await clock.advance(0)

    expect([started(), log]).toEqual([{ go: true }, [
      ['join', { id: 'entry-1', text, iri: LIVE, room: `site.test${LIVE}#html@2`, cookie: 'admin', user: '/_api/users/admin', canWrite: true }],
      ['heard', 'entry-1', { type: 'start', opId: 'op-1', op: restore() }],
      ['leave', 'entry-1'],
    ]])
  })

  test('a done is answered once its op unlocks, and a fail with its reason', async () => {
    const { clock, send, tell } = entryOn()
    const done = send({ type: 'done', opId: 'op-1', ok: true })
    const failed = send({ type: 'start', opId: 'op-2', op: restore() })
    await clock.advance(0)
    tell('entry-1', { type: 'unlock', opId: 'op-1', ops: 1, changed: true, sv: new Uint8Array(), edit: new Uint8Array(), base: new Uint8Array(), takeOut: new Uint8Array(), prior: new Uint8Array() })
    tell('entry-2', { type: 'fail', opId: 'op-2', reason: 'busy' })
    await clock.advance(0)

    expect([done(), failed()]).toEqual([{ done: true }, { fail: 'busy' }])
  })

  test('a start whose request closes before `go` fails `closed`, and one never answered fails after 15 s', async () => {
    const { clock, send } = entryOn()
    let close = () => {}
    const closing = send({ type: 'start', opId: 'op-1', op: restore() }, new Promise<void>(resolve => close = resolve))
    const silent = send({ type: 'start', opId: 'op-2', op: restore() })
    await clock.advance(200)
    close()
    await clock.advance(14_700)
    const early = silent()
    await clock.advance(200)

    expect([closing(), early, silent()]).toEqual([{ fail: 'closed' }, undefined, { fail: 'timeout' }])
  })

  test.each([
    ['at once', async () => {}],
    ['a turn later', () => new Promise(resolve => setTimeout(resolve, 0))],
    ['after a hold and a renewal', async () => {
      const held = deferred()
      setTimeout(held.resolve, 0)
      await held.promise
      await Promise.resolve()
    }],
  ])('an admin\'s start is heard after its join, whatever order the join\'s awaits settle in: %s', async (_, settles) => {
    const { clock, log, send, tell } = entryOn(async (log) => {
      await settles()
      log.push(['in'])
    })
    const started = send({ type: 'start', opId: 'op-1', op: restore() })
    await new Promise(resolve => setTimeout(resolve, 5))
    tell('entry-1', { type: 'go', opId: 'op-1' })
    await clock.advance(0)

    expect([started(), log.map(entry => (entry as unknown[])[0])]).toEqual([{ go: true }, ['join', 'in', 'heard', 'leave']])
  })

  test.each([
    ['closed', 200, (close: () => void) => close()],
    ['timed out', 15_100, () => {}],
  ])('an admin\'s start whose request is answered %s before its join is in never runs, though the join comes in', async (_, wait, end) => {
    const joined = deferred()
    const { clock, log, send } = entryOn(() => joined.promise)
    let close = () => {}
    const started = send({ type: 'start', opId: 'op-1', op: restore() }, new Promise<void>(resolve => close = resolve))
    await clock.advance(100)
    end(close)
    await clock.advance(wait)
    joined.resolve()
    await clock.advance(0)

    expect([started(), log.map(entry => (entry as unknown[])[0])]).toEqual([{ fail: wait > 15_000 ? 'timeout' : 'closed' }, ['join', 'leave']])
  })

  test('an admin\'s done whose request closes before its join is in still goes through once it has joined', async () => {
    const joined = deferred()
    const { clock, log, send } = entryOn(() => joined.promise)
    let close = () => {}
    const done = send({ type: 'done', opId: 'op-1', ok: true }, new Promise<void>(resolve => close = resolve))
    await clock.advance(100)
    close()
    await clock.advance(100)
    joined.resolve()
    await clock.advance(0)

    expect([done(), (log as unknown[][]).filter(([kind]) => kind === 'heard').map(([, , message]) => message), log.length]).toEqual([{ fail: 'closed' }, [{ type: 'done', opId: 'op-1', ok: true }], 3])
  })

  test('an admin\'s start heard before its request closes stays with the relay, and its connection leaves', async () => {
    const { clock, log, send } = entryOn()
    let close = () => {}
    const started = send({ type: 'start', opId: 'op-1', op: restore() }, new Promise<void>(resolve => close = resolve))
    await clock.advance(0)
    close()
    await clock.advance(0)

    expect([started(), log.map(entry => (entry as unknown[])[0])]).toEqual([{ fail: 'closed' }, ['join', 'heard', 'leave']])
  })
})

describe('a plain request to start or finish an action', () => {
  const start = (op: object) => ({ iri: LIVE, field: 'html', gen: 2, body: { type: 'start', opId: 'op-1', op } })

  test('is read for a publish, a delete or a restore, with the room\'s gen', () => {
    const read = ['publish', 'delete', 'restore'].map(kind => readOpRequest(start({ kind, iri: LIVE, targetIri: LIVE }))?.body)

    expect(read).toEqual(['publish', 'delete', 'restore'].map(kind => ({ type: 'start', opId: 'op-1', op: { kind, iri: LIVE, targetIri: LIVE }, gen: 2 })))
  })

  test('a keep or an unknown action kind is refused', () => {
    expect([readOpRequest(start({ kind: 'keep', room: `site.test${LIVE}#html@0`, update: '' })), readOpRequest(start({ kind: 'handoff', room: `site.test${LIVE}#html@0` }))]).toEqual([undefined, undefined])
  })

  test('a finish is read with its outcome, and anything else, or a field or text not named plainly, is refused', () => {
    const done = { iri: LIVE, field: 'html', body: { type: 'done', opId: 'op-1', ok: false } }

    expect([
      readOpRequest(done)?.body,
      readOpRequest({ ...done, body: { type: 'locked', opId: 'op-1', sv: '' } }),
      readOpRequest({ ...done, field: 'html.x' }),
      readOpRequest({ ...done, iri: 'https://elsewhere.test/component/1' }),
      readOpRequest({ ...done, gen: -1 }),
      readOpRequest(undefined),
    ]).toEqual([{ type: 'done', opId: 'op-1', ok: false, gen: 0 }, undefined, undefined, undefined, undefined, undefined])
  })
})
