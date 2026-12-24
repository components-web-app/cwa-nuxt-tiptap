import { appendFileSync, readFileSync } from 'node:fs'
import { seedRandom } from '../../../../test/utils/seeded-random'
import { describe, expect, test } from 'vitest'
import { createWorld, NESTED, tick } from '../../../../test/utils/shared-field-world'
import type { Kind, Op } from '../../../../test/utils/shared-field-world'
import { mineOf } from './server-state'

type Mode = 'flat' | 'nested' | 'flat, deleted and cold' | 'nested, deleted and cold'
const STEPS: [Kind, number][] = [['type', 12], ['paragraph', 2], ['save', 6], ['refresh', 2], ['deliver', 12], ['apply', 12], ['answer', 12], ['publish', 1], ['edit', 1], ['remove', 1], ['cut', 1], ['restore', 1], ['reload', 1], ['keep', 4]]
const NESTED_STEPS: [Kind, number][] = [['erase', 2], ['retype', 1], ['mark', 1], ['bold', 1], ['edit', 1]]
const COLD_STEPS: [Kind, number][] = [['deleteDraft', 1], ['cold', 2]]
const SERVER_STEPS: [Kind, number][] = [['theirs', 4], ['close', 1], ['hold', 1], ['release', 1], ['flush', 1], ['fail', 1], ['crash', 1], ['redisDown', 1], ['redisUp', 1], ['lose', 1], ['wait', 2]]
const WEIGHTS: Record<Mode, [Kind, number][]> = {
  'flat': [...STEPS, ...SERVER_STEPS],
  'nested': [...STEPS, ...NESTED_STEPS, ...SERVER_STEPS],
  'flat, deleted and cold': [...STEPS, ...COLD_STEPS, ...SERVER_STEPS],
  'nested, deleted and cold': [...STEPS, ...NESTED_STEPS, ...COLD_STEPS, ...SERVER_STEPS],
}

function random(seed: number) {
  let value = seed >>> 0 || 1
  return () => {
    value ^= value << 13
    value ^= value >>> 17
    value ^= value << 5
    return (value >>> 0) / 2 ** 32
  }
}

function opsFor(seed: number, mode: Mode, length = 90): { servers: number, ops: Op[] } {
  const next = random(seed)
  const total = WEIGHTS[mode].reduce((sum, [, weight]) => sum + weight, 0)
  const ops = Array.from({ length }, () => {
    let roll = next() * total
    const [kind] = WEIGHTS[mode].find(([, weight]) => (roll -= weight) < 0)!
    return { kind, at: Math.floor(next() * 3), pick: Math.floor(next() * 1000) }
  })
  return { servers: 2 + Math.floor(next() * 2), ops }
}

async function play(seed: number, servers: number, ops: Op[], mode: Mode, verbose = false) {
  seedRandom(seed)
  const world = createWorld(mode.startsWith('nested') ? { live: { html: NESTED, version: 1 } } : {})
  world.verbose = verbose
  for (let index = 0; index < servers; index++) {
    world.start(index)
  }
  seed % 4 && await world.settle()
  const taken: Partial<Record<Kind | 'asked', number>> = {}
  for (const op of ops) {
    await world.run(op) && (taken[op.kind] = (taken[op.kind] ?? 0) + 1)
    world.asking() && (taken.asked = (taken.asked ?? 0) + 1)
    await tick()
    world.check()
    verbose && world.trace.push(`    ${world.look()}`)
  }
  let found: string[]
  try {
    await world.quiesce()
    found = world.problems()
  }
  catch (error) {
    found = [(error as Error).message]
  }
  return { found, trace: world.trace, taken }
}

async function shrink(seed: number, servers: number, ops: Op[], mode: Mode, rounds = 1) {
  let kept = ops
  for (let round = 0; round < rounds; round++) {
    for (let index = kept.length - 1; index >= 0; index--) {
      const fewer = [...kept.slice(0, index), ...kept.slice(index + 1)]
      if ((await play(seed, servers, fewer, mode)).found.length) {
        kept = fewer
      }
    }
  }
  return kept
}

const CI_SEEDS = [...Array.from({ length: 150 }, (_, index) => index + 1), 161, 898, 1510, 1589, 3885, 3969]

const NESTED_SEEDS = Array.from({ length: 150 }, (_, index) => index + 1)

describe.each([['paragraphs', 'flat', CI_SEEDS], ['nested blocks, block types, marks and erasing', 'nested', NESTED_SEEDS]] as const)('a field\'s shared text of %s on two or three servers, under random typing, saves, refusals, Redis delays and writes from outside', (_, mode, seeds) => {
  test.each(seeds)('keeps every word once in every server and the stored HTML, but words removed and typing a change from outside or a keep replaced, and brings none back (seed %i)', async (seed) => {
    const { servers, ops } = opsFor(seed, mode)
    const { found } = await play(seed, servers, ops, mode)
    if (found.length) {
      const replay = await play(seed, servers, await shrink(seed, servers, ops, mode), mode)
      expect({ seed, found, trace: replay.trace }).toEqual({ seed, found: [], trace: [] })
    }
  }, 60_000)
})

const HANDOFF_RACES: [string, number, number, Mode, Op[]][] = [
  ['a publish while the live text hands on, before the draft\'s text opens', 97, 3, 'flat', [{ kind: 'type', at: 1, pick: 232 }, { kind: 'save', at: 1, pick: 165 }, { kind: 'apply', at: 0, pick: 292 }, { kind: 'answer', at: 2, pick: 465 }, { kind: 'apply', at: 0, pick: 746 }, { kind: 'publish', at: 2, pick: 428 }]],
  ['a publish of a draft whose first save added a paragraph', 102, 2, 'flat', [{ kind: 'paragraph', at: 0, pick: 690 }, { kind: 'save', at: 0, pick: 214 }, { kind: 'apply', at: 2, pick: 969 }, { kind: 'apply', at: 1, pick: 298 }, { kind: 'publish', at: 0, pick: 106 }]],
  ['a server that crashes and loses Redis as another\'s save makes the draft', 109, 3, 'flat', [{ kind: 'type', at: 2, pick: 805 }, { kind: 'deliver', at: 2, pick: 340 }, { kind: 'deliver', at: 0, pick: 418 }, { kind: 'save', at: 1, pick: 57 }, { kind: 'crash', at: 2, pick: 26 }, { kind: 'redisDown', at: 2, pick: 777 }]],
  ['a publish of a draft made from typing on another server', 126, 2, 'flat', [{ kind: 'type', at: 2, pick: 702 }, { kind: 'save', at: 0, pick: 133 }, { kind: 'apply', at: 2, pick: 483 }, { kind: 'apply', at: 2, pick: 214 }, { kind: 'publish', at: 2, pick: 393 }]],
  ['a publish of a draft typed into on the server that took it in', 126, 2, 'flat', [{ kind: 'type', at: 2, pick: 702 }, { kind: 'save', at: 0, pick: 133 }, { kind: 'apply', at: 1, pick: 907 }, { kind: 'apply', at: 1, pick: 74 }, { kind: 'type', at: 1, pick: 166 }, { kind: 'publish', at: 2, pick: 393 }]],
  ['a second save elsewhere while the live text hands on', 106, 2, 'nested', [{ kind: 'type', at: 2, pick: 161 }, { kind: 'save', at: 0, pick: 156 }, { kind: 'apply', at: 0, pick: 657 }, { kind: 'save', at: 1, pick: 100 }, { kind: 'apply', at: 0, pick: 152 }, { kind: 'bold', at: 0, pick: 888 }]],
]

describe('races between a live text handing on to its draft and a publish, a change from outside, a crash or a save elsewhere', () => {
  test.each(HANDOFF_RACES)('keep every word once and bring none back: %s (seed %i)', async (_, seed, servers, mode, ops) => {
    const { found } = await play(seed, servers, ops, mode)

    expect(found).toEqual([])
  }, 60_000)

  test.each([[97, 'flat'], [102, 'flat'], [109, 'flat'], [126, 'flat'], [97, 'nested'], [106, 'nested']] as const)('keep every word once and bring none back through the whole of seed %i (%s)', async (seed, mode) => {
    const { servers, ops } = opsFor(seed, mode)
    const { found } = await play(seed, servers, ops, mode)

    expect(found).toEqual([])
  }, 60_000)
})

const LOSSY_SEEDS = Array.from({ length: 40 }, (_, index) => index + 1)

describe('three linked servers on a Redis that loses messages at random, one killed while it applies a change from outside, and one whose clock runs 5 seconds ahead', () => {
  test.each(LOSSY_SEEDS)('end with every server holding the same view of the text, and no window read-only (seed %i)', async (seed) => {
    seedRandom(seed)
    const lose = random(seed * 7919)
    const world = createWorld({}, { lossy: () => lose() < 0.15, skew: { 2: 5000 } })
    for (let index = 0; index < 3; index++) {
      world.start(index)
    }
    await world.settle()
    world.outsideAdds()
    world.refresh(0)
    for (const label of ['get state', 'get', 'get state']) {
      await world.handle(0, label)
    }
    const killed = mineOf(world.servers[0]!.states).applying
    world.crash(0)
    for (const op of opsFor(seed, 'flat', 60).ops) {
      await world.run(op)
      await tick()
    }

    await world.quiesce()
    const views = world.views()

    expect({ seed, killed, same: new Set(views).size, readOnly: views.filter(view => view.includes('"waits":true') || view.includes('"held"')) }).toEqual({ seed, killed: true, same: 1, readOnly: [] })
  }, 60_000)
})

test('a seed plays out the same way every time', async () => {
  const runs = []
  for (let run = 0; run < 3; run++) {
    const { servers, ops } = opsFor(1083, 'flat')
    runs.push((await play(1083, servers, ops, 'flat')).trace.join('\n'))
  }

  expect(new Set(runs).size).toBe(1)
}, 60_000)

describe.runIf(process.env.MODEL_SEEDS || process.env.MODEL_SHRINK || process.env.MODEL_REPLAY)('exploring seeds', () => {
  const print = (...parts: unknown[]) => appendFileSync(process.env.MODEL_OUT ?? 'model-out.txt', `${parts.join(' ')}\n`)
  test('prints each failing seed, or the minimal trace of one', async () => {
    const mode: Mode = process.env.MODEL_MODE as Mode ?? (process.env.MODEL_NESTED ? 'nested' : 'flat')
    if (process.env.MODEL_REPLAY) {
      const text = /^\d+$/.test(process.env.MODEL_REPLAY) ? '' : readFileSync(process.env.MODEL_REPLAY, 'utf8')
      const { seed, servers, ops } = text ? JSON.parse(text.slice(text.indexOf('{'))) : { seed: Number(process.env.MODEL_REPLAY), ...opsFor(Number(process.env.MODEL_REPLAY), mode) }
      const replay = await play(seed, servers, ops, mode, true)
      print(JSON.stringify({ found: replay.found, trace: replay.trace }, null, 1))
      return
    }
    if (process.env.MODEL_SHRINK) {
      const seed = Number(process.env.MODEL_SHRINK)
      const { servers, ops } = opsFor(seed, mode)
      const kept = await shrink(seed, servers, ops, mode, 3)
      const replay = await play(seed, servers, kept, mode, true)
      print(JSON.stringify({ seed, servers, ops: kept, found: replay.found, trace: replay.trace }, null, 1))
      return
    }
    const [from, to] = process.env.MODEL_SEEDS!.split('-').map(Number)
    const seeds = process.env.MODEL_SEEDS!.includes(',') ? process.env.MODEL_SEEDS!.split(',').map(Number) : Array.from({ length: to! - from! + 1 }, (_, index) => from! + index)
    const failing: number[] = []
    const steps: Partial<Record<Kind | 'asked', number>> = {}
    for (const seed of seeds) {
      const { servers, ops } = opsFor(seed, mode)
      const { found, taken } = await play(seed, servers, ops, mode)
      Object.entries(taken).forEach(([kind, count]) => steps[kind as Kind] = (steps[kind as Kind] ?? 0) + count!)
      if (found.length) {
        failing.push(seed)
        print('SEED', seed, JSON.stringify(found).slice(0, 300))
      }
    }
    print('STEPS TAKEN', JSON.stringify(steps))
    print('FAILING', failing.length, 'of', seeds.length, JSON.stringify(failing))
  }, 3_600_000)
})
