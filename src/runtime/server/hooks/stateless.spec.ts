import { describe, expect, test } from 'vitest'
import type { Connection } from '@hocuspocus/server'
import { fakeApi, HOST, LIVE, roomOf, serverFetchOver } from '../../../../test/utils/site-collaboration'
import { TEST_SECRET } from '../../../../test/utils/signed-blobs'
import { deferred } from '../../../../test/utils/deferred'
import { encodeMessage } from '../../co-editing/protocol'
import type { Messages } from '../../co-editing/protocol'
import { pairOf } from '../../co-editing/shared-text'
import { createApiFetch } from '../saving/api'
import { createJoinThrottle } from '../access/join-throttle'
import { createTextAccess } from '../access/text-of'
import { createGrants } from '../access/grants'
import type { Relay } from '../relay/relay'
import { createAuth } from './auth'
import { createJoin } from './join'
import { createLeave } from './leave'
import { createStateless } from './stateless'
import { createSessions } from './sessions'
import { SESSION_CLOSES } from './closes'
import { connTag } from '../collaboration-log'
import type { SessionClose } from './closes'

const NOW = 1_800_000_000_000
const grants = createGrants(TEST_SECRET)
const settle = () => new Promise(resolve => setTimeout(resolve, 0))

async function world({ taken = true, owed = false } = {}) {
  const fake = fakeApi()
  const real = createApiFetch(cookie => serverFetchOver(() => fake)({ cookie }) as never)
  const auth = createAuth({ textAccess: createTextAccess(async () => real), joins: createJoinThrottle({ limit: 300, windowMs: 60_000 }), claim: () => true, letIn: () => {}, known: () => false, log: () => {}, grants, refused: () => {}, now: () => NOW })
  const token = pairOf(grants.issue({ site: HOST, iri: LIVE, field: 'html', gen: 0, user: '/_api/_/users/session=a' }, NOW, 7))
  const context = { ...await auth({ requestHeaders: new Headers({ 'cookie': 'session=a', 'x-forwarded-host': HOST }), documentName: roomOf(), context: { address: '127.0.0.1' }, token }) }

  const log: unknown[] = []
  const answers: string[] = []
  const closes: unknown[] = []
  const entered = deferred()
  const relay = {
    async join({ id }: { id: string }) {
      log.push(['join', id])
      await entered.promise
      log.push(['in', id])
      return { joined: taken }
    },
    heard: (id: string, message: Messages['fromWindow']) => void log.push(['heard', id, message.type]),
    flush: async (id: string) => (log.push(['flush', id]), { '@id': LIVE }),
    leave: (id: string) => void log.push(['leave', id]),
  } as unknown as Relay
  const siteOf = async () => ({ relay })
  const refused = deferred<SessionClose | undefined>()
  let open = true
  const connection = { socketId: 'socket', sessionId: 'tab', document: { name: roomOf(), hasConnection: () => open }, context, close: (close: unknown) => void closes.push(close), sendStateless: (answer: string) => void answers.push(answer) } as unknown as Connection
  const sessions = createSessions()
  const logged: [string, unknown][] = []
  const join = createJoin({ refusal: () => refused.promise, sessions, siteOf, log: (event, fields) => void logged.push([event, fields]) })
  const owes = { taken: owed }
  const owedBy = async (key: string) => {
    if (owes.taken) {
      log.push(['taken out', key, sessions.people().length])
      owes.taken = false
    }
  }
  const leave = createLeave({ sessions, siteOf, owed: owedBy, forget: key => void log.push(...owed ? [['forget', key]] : []), log: (event, fields) => void logged.push([event, fields]) })
  const stateless = createStateless()

  return {
    key: context.key,
    log,
    logged,
    sessions,
    answers,
    closes,
    entered,
    refused,
    send: (message: Messages['fromWindow']) => stateless({ payload: encodeMessage('fromWindow', message), connection }),
    flush: (flush: string) => stateless({ payload: JSON.stringify({ flush }), connection }),
    connected: () => join({ connection, context, documentName: roomOf() }),
    disconnect: () => {
      open = false
      return leave({ context, documentName: roomOf() })
    },
  }
}

describe('what a window sends while its join is checked', () => {
  test('a window\'s message sent before its join is in is heard once it is, in order', async () => {
    const { log, answers, entered, refused, send, flush, connected } = await world()
    const id = `socket:${roomOf()}:tab`
    send({ type: 'hello' })
    const joined = connected()
    send({ type: 'refresh' })
    flush('flush-1')
    refused.resolve(undefined)
    await settle()
    send({ type: 'locked', opId: 'op-1', sv: new Uint8Array([1]), seen: new Uint8Array([2]) })
    entered.resolve()
    await joined
    await settle()

    expect([log, answers]).toEqual([[
      ['join', id],
      ['in', id],
      ['heard', id, 'hello'],
      ['heard', id, 'refresh'],
      ['flush', id],
      ['heard', id, 'locked'],
    ], [JSON.stringify({ flushed: 'flush-1', saved: { '@id': LIVE } })]])
  })

  test('a refused join\'s messages are dropped', async () => {
    const { log, answers, closes, refused, send, flush, connected, disconnect } = await world()
    send({ type: 'hello' })
    const joined = connected()
    flush('flush-1')
    refused.resolve(SESSION_CLOSES.seen)
    await joined
    send({ type: 'refresh' })
    await disconnect()
    send({ type: 'refresh' })
    await settle()

    expect([log, answers, closes]).toEqual([[], [], [SESSION_CLOSES.seen]])
  })

  test('a window that leaves while its join is checked has what it sent dropped', async () => {
    const { log, entered, refused, send, connected, disconnect } = await world()
    send({ type: 'hello' })
    const joined = connected()
    await disconnect()
    refused.resolve(undefined)
    entered.resolve()
    await joined
    await settle()

    expect(log.filter(entry => (entry as unknown[])[0] === 'heard')).toEqual([])
  })

  test('the opened and closed lines name the window by the same tag as its ended and dropped lines', async () => {
    const { logged, entered, refused, connected, disconnect } = await world()
    const joined = connected()
    refused.resolve(undefined)
    entered.resolve()
    await joined
    await disconnect()

    const conn = connTag(`socket:${roomOf()}:tab`)
    expect(logged.filter(([event]) => ['opened', 'closed'].includes(event))).toEqual([['opened', { document: roomOf(), conn }], ['closed', { document: roomOf(), conn }]])
  })

  test('a connection closing while its take-out is owed has it taken out before it leaves, and no leaving save goes out for it', async () => {
    const { key, log, entered, refused, connected, disconnect } = await world({ owed: true })
    const id = `socket:${roomOf()}:tab`
    const joined = connected()
    refused.resolve(undefined)
    entered.resolve()
    await joined
    await disconnect()

    expect(log.filter(entry => ['taken out', 'leave', 'forget'].includes((entry as unknown[])[0] as string))).toEqual([['taken out', key, 1], ['leave', id], ['forget', key]])
  })

  test('a window that leaves while its join is checked is never added or joined', async () => {
    const { log, sessions, entered, refused, connected, disconnect } = await world()
    const joined = connected()
    await disconnect()
    refused.resolve(undefined)
    entered.resolve()
    await joined
    await settle()

    expect([log, sessions.people().map(({ id }) => id)]).toEqual([[], []])
  })

  test('a join the relay didn\'t take closes its session to join again, drops what it sent, and says so in the log', async () => {
    const { log, logged, closes, entered, refused, send, connected } = await world({ taken: false })
    send({ type: 'hello' })
    const joined = connected()
    refused.resolve(undefined)
    entered.resolve()
    await joined
    send({ type: 'refresh' })
    await settle()

    expect([log.filter(entry => (entry as unknown[])[0] === 'heard'), closes, logged.filter(([event]) => event === 'join-lost')]).toEqual([[], [SESSION_CLOSES.closed], [['join-lost', { document: roomOf(), conn: connTag(`socket:${roomOf()}:tab`) }]]])
  })
})
