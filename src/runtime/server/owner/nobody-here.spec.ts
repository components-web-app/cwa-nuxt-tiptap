import { describe, expect, test, vi } from 'vitest'
import type { SaveOutcome } from './core'
import { createNobodyHere } from './nobody-here'

function world() {
  const timers: (() => void)[] = []
  let finish: (outcome: SaveOutcome) => void = () => {}
  const state = { present: false, busy: false }
  const deps = {
    clock: { now: () => 0, after: (_ms: number, run: () => void) => {
      timers.push(run)
      return () => {}
    } },
    present: () => state.present,
    stillHere: async () => {},
    busy: () => state.busy,
    dirty: () => true,
    save: vi.fn(() => new Promise<SaveOutcome>(resolve => finish = resolve)),
    mark: vi.fn(async () => {}),
    release: vi.fn(async () => {}),
    warn: vi.fn(),
    log: vi.fn(),
  }
  const nobody = createNobodyHere(deps)
  const settle = () => new Promise(resolve => setImmediate(resolve))
  return { nobody, deps, state, settle, renew: () => timers.shift()?.(), saved: () => finish('saved') }
}

describe('nobody here', () => {
  test.each([
    ['someone joins', (state: { present: boolean, busy: boolean }) => state.present = true],
    ['an op starts', (state: { present: boolean, busy: boolean }) => state.busy = true],
  ])('never marks or lets the text go when %s while its save runs', async (_name, meanwhile) => {
    const { nobody, deps, state, settle, renew, saved } = world()
    nobody.start()
    renew()
    await settle()
    meanwhile(state)
    saved()
    await settle()

    expect([deps.save.mock.calls.length, deps.mark.mock.calls.length, deps.release.mock.calls.length]).toEqual([1, 0, 0])
  })

  test('marks and lets the text go after its save when still nobody is here', async () => {
    const { nobody, deps, settle, renew, saved } = world()
    nobody.start()
    renew()
    await settle()
    saved()
    await settle()

    expect([deps.mark.mock.calls.length, deps.release.mock.calls.length]).toEqual([1, 1])
  })

  test.each([
    ['a window joins', (state: { present: boolean, busy: boolean }) => state.present = true],
    ['an op starts', (state: { present: boolean, busy: boolean }) => state.busy = true],
  ])('never lets the text go when %s while it is marked for compaction', async (_name, meanwhile) => {
    const { nobody, deps, state, settle, renew, saved } = world()
    let marked = () => {}
    deps.mark.mockImplementation(() => new Promise<void>(resolve => marked = resolve))
    nobody.start()
    renew()
    await settle()
    saved()
    await settle()
    meanwhile(state)
    marked()
    await settle()

    expect([deps.mark.mock.calls.length, deps.release.mock.calls.length]).toEqual([1, 0])
  })
})
