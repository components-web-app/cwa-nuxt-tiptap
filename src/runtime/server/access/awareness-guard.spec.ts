import { describe, expect, test } from 'vitest'
import * as Y from 'yjs'
import { Awareness, encodeAwarenessUpdate } from 'y-protocols/awareness'
import { authFrame, awarenessFrame, createGuardedServers, SITE } from '../../../../test/utils/relay-sockets'
import { guardAwareness } from './awareness-guard'

const ANN = 11
const BEN = 21

function stateOf(client: number, ...states: (Record<string, unknown> | null)[]) {
  const doc = new Y.Doc()
  doc.clientID = client
  const awareness = new Awareness(doc)
  states.forEach(state => awareness.setLocalState(state))
  const update = encodeAwarenessUpdate(awareness, [client])
  awareness.destroy()
  return update
}

const ISSUED: Record<string, number[]> = { ann: [ANN], ben: [BEN] }

async function world(contextOf = (token: string): object => ({ site: SITE, key: token, user: token, ids: new Set(ISSUED[token]) })) {
  const servers = await createGuardedServers(() => guardAwareness(), ['a'], contextOf)
  const windows = new Map<string, ReturnType<typeof servers.connect>>()
  async function window(user: string) {
    const made = servers.connect('a')
    await made.send(authFrame(user, user))
    windows.set(user, made)
  }
  const send = (user: string, ...updates: Uint8Array[]) => windows.get(user)!.send(...updates.map(update => awarenessFrame(user, update)))
  const states = () => Object.fromEntries(servers.doc('a')!.awareness.getStates())
  return { window, send, states }
}

const caret = (userId: string) => ({ user: { userId, color: '#000' } })

describe('a window\'s awareness, before it reaches the room', () => {
  test('keeps only the states of the editor IDs the server issued to its connection, each naming that user', async () => {
    const made = await world()
    await made.window('ann')

    await made.send('ann', stateOf(ANN, caret('ann')), stateOf(BEN, caret('ben')), stateOf(99, caret('ann')))

    expect(made.states()).toEqual({ [ANN]: caret('ann') })
  })

  test('a state naming another user shows its connection\'s own, and keeps the rest of what it says', async () => {
    const made = await world()
    await made.window('ann')

    await made.send('ann', stateOf(ANN, { ...caret('ben'), cursor: 1 }))

    expect(made.states()).toEqual({ [ANN]: { ...caret('ann'), cursor: 1 } })
  })

  test('a removal of another user\'s ID is dropped, while one of its own is taken', async () => {
    const made = await world()
    await made.window('ann')
    await made.window('ben')
    await made.send('ben', stateOf(BEN, caret('ben')))
    await made.send('ann', stateOf(ANN, caret('ann')))

    await made.send('ann', stateOf(BEN, caret('ben'), null, null), stateOf(ANN, caret('ann'), null, null))

    expect(made.states()).toEqual({ [BEN]: caret('ben') })
  })

  test.each([['naming a user', { site: SITE, user: 'ann', ids: new Set([ANN]) }], ['naming none', { site: SITE }]])('a connection that is nobody\'s, %s, sets nothing', async (_name, context) => {
    const made = await world(() => context)
    await made.window('ann')

    await made.send('ann', stateOf(ANN, caret('ann')))

    expect(made.states()).toEqual({})
  })
})

describe('awareness through the guard\'s hook', () => {
  const person = { id: '', key: 'k', user: 'ann', cookie: '', site: SITE, text: { site: SITE, iri: '/c/1', field: 'html' }, iri: '/c/1', room: '', target: '', ids: new Set([ANN, ANN + 1]) }
  const run = (states: Map<number, Record<string, any>>, connection: unknown = {}) => guardAwareness().beforeHandleAwareness!({ connection, context: person, states, removedClients: new Set() } as never)

  test('from no connection, as linked servers pass it on, is taken as it is', async () => {
    const states = new Map([[BEN, caret('ben')]])
    await run(states, null)

    expect(Object.fromEntries(states)).toEqual({ [BEN]: caret('ben') })
  })

  test('a state that names no user is kept as it is', async () => {
    const states = new Map<number, Record<string, any>>([[ANN, { cursor: 1 }], [ANN + 1, { user: 'ann' }]])
    await run(states)

    expect(Object.fromEntries(states)).toEqual({ [ANN]: { cursor: 1 }, [ANN + 1]: { user: 'ann' } })
  })

  test('of a 53-bit editor ID the server issued is taken whole', async () => {
    const wide = Number.MAX_SAFE_INTEGER
    const made = await world(token => ({ site: SITE, key: token, user: token, ids: new Set([wide]) }))
    await made.window('ann')

    await made.send('ann', stateOf(wide, caret('ann')), stateOf(wide - 1, caret('ann')))

    expect(made.states()).toEqual({ [wide]: caret('ann') })
  })
})
