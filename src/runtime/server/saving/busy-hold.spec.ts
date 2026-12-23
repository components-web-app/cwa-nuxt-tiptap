import { afterEach, describe, expect, test, vi } from 'vitest'
import * as Y from 'yjs'
import { createBusyHold } from './busy-hold'
import { createTyping } from './typing'
import { heldFor } from '../../co-editing/records'
import { createRecords, viewOf } from '../text/records'
import { createServerStates, statesOf } from '../text/server-state'
import type { ServerStates } from '../text/server-state'
import { linkStates, sendOwn } from '../../../../test/utils/linked-states'

const by = (key: string) => ({ source: 'connection', connection: { context: { key } } })

const heldIn = (states: ServerStates) => heldFor(viewOf(createRecords(), states, '/live'))

function linked(docs: readonly [Y.Doc, Y.Doc]) {
  docs.forEach((doc, at) => doc.on('update', (update: Uint8Array, origin: unknown) => {
    (origin as { source?: string })?.source !== 'redis' && Y.applyUpdate(docs[1 - at]!, update, { source: 'redis' })
  }))
}

function linkedServers() {
  const docs = [new Y.Doc(), new Y.Doc()] as const
  const states = [createServerStates(createRecords()), createServerStates(createRecords())] as const
  linked(docs)
  linkStates(...states)
  const typing = createTyping<Y.Doc>()
  const freed = [0, 0]
  const holds = states.map((ofText, at) => {
    const hold = createBusyHold<object>(ofText, { free: () => freed[at]!++ })
    typing.watch(docs[at]!)
    return hold
  })
  return { docs, states, holds, typing, freed }
}

afterEach(() => {
  vi.useRealTimers()
})

describe('a text held on one of the linked servers', () => {
  test('keeps typing from a window on another server', async () => {
    const { docs: [here, there], states: [, statesThere], holds: [hold], typing } = linkedServers()
    there.getText('t').insert(0, 'Start')
    const window = {}
    hold!.ask(window, 'publishing')
    hold!.take(window, 'publishing')

    there.transact(() => there.getText('t').insert(5, ' typed'), by('b'))
    await new Promise(resolve => setTimeout(resolve))

    expect([heldIn(statesThere!), here.getText('t').toString(), there.getText('t').toString(), typing.typed(there)]).toEqual(['publishing', 'Start typed', 'Start typed', ['b']])
  })

  test('once flushed on one server, saves on none until the hold ends, then frees each to save', () => {
    const { holds: [hold, other], freed } = linkedServers()
    const window = {}
    hold!.ask(window, 'publishing')
    hold!.take(window, 'publishing')
    const before = [hold!.saves(), other!.saves()]

    hold!.flushed()
    const flushed = [hold!.saves(), other!.saves(), [...freed]]
    hold!.ask(window, false)

    expect([before, flushed, [hold!.saves(), other!.saves()], freed]).toEqual([[true, true], [false, false, [0, 0]], [true, true], [1, 1]])
  })

  test('a flush on one server marks only its own window\'s hold, so it never brings back a hold another window released that it had not heard of yet', () => {
    const states = [createServerStates(createRecords()), createServerStates(createRecords())] as const
    const [here, there] = states.map(ofText => createBusyHold<object>(ofText))
    const sync = () => states.forEach((ofText, at) => sendOwn(ofText, states[1 - at]!))
    const [adding, publishing] = [{}, {}]
    here!.ask(adding, 'adding')
    here!.take(adding, 'adding')
    there!.ask(publishing, 'publishing')
    there!.take(publishing, 'publishing')
    sync()

    here!.ask(adding, false)
    there!.flushed()
    sync()

    expect(states.map(ofText => statesOf(ofText).flatMap(({ holds }) => Object.values(holds)).map(({ reason, flushed }) => [reason, flushed]))).toEqual([[['publishing', true]], [['publishing', true]]])
  })

  test('still taken on a linked server, is kept there and everywhere, also by a server that loads the text with it', async () => {
    const { states: [here, there], holds: [hold] } = linkedServers()
    const window = {}
    hold!.ask(window, 'publishing')
    hold!.take(window, 'publishing')
    const loaded = createServerStates(createRecords())
    linkStates(here!, loaded)

    createBusyHold<object>(loaded)

    expect([heldIn(here!), heldIn(there!), heldIn(loaded)]).toEqual(['publishing', 'publishing', 'publishing'])
  })
})

test('a hold stays in the view of a server whose clock is 5 seconds ahead of the holder\'s for the holder\'s 30 seconds, then ends there once, never early or flickering', () => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
  const [behind, ahead] = [createServerStates(createRecords()), createServerStates(createRecords())]
  linkStates(behind, ahead)
  const hold = createBusyHold<object>(behind, { now: () => Date.now() - 5000 })
  createBusyHold<object>(ahead)
  const changes: string[] = []
  ahead.on('change', () => changes.push(heldIn(ahead) ?? 'free'))
  const window = {}
  hold.ask(window, 'publishing')
  hold.take(window, 'publishing')
  const seen: string[] = []

  for (let second = 0; second < 35; second++) {
    seen.push(viewOf(createRecords(), ahead, '/live').held?.reason ?? 'free')
    vi.advanceTimersByTime(1000)
  }

  expect([seen.lastIndexOf('publishing'), seen.indexOf('free'), changes]).toEqual([29, 30, ['publishing', 'free']])
})
