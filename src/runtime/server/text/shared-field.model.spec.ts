import { appendFileSync, readFileSync } from 'node:fs'
import { seedRandom } from '../../../../test/utils/seeded-random'
import { describe, expect, test } from 'vitest'
import { createWorld, NESTED, tick } from '../../../../test/utils/shared-field-world'
import type { Kind, Op } from '../../../../test/utils/shared-field-world'

type Mode = 'flat' | 'nested' | 'flat, deleted and cold' | 'nested, deleted and cold'
const WEIGHTS: Record<Mode, [Kind, number][]> = {
  'flat': [['type', 12], ['paragraph', 2], ['save', 6], ['refresh', 2], ['deliver', 12], ['apply', 12], ['answer', 12], ['publish', 1], ['edit', 1], ['remove', 1], ['cut', 1], ['restore', 1], ['reload', 1], ['keep', 1]],
  'nested': [['type', 12], ['paragraph', 2], ['erase', 2], ['retype', 1], ['mark', 1], ['save', 6], ['refresh', 2], ['deliver', 12], ['apply', 12], ['answer', 12], ['publish', 1], ['edit', 2], ['remove', 1], ['cut', 1], ['bold', 1], ['restore', 1], ['reload', 1], ['keep', 1]],
  'flat, deleted and cold': [['type', 12], ['paragraph', 2], ['save', 6], ['refresh', 2], ['deliver', 12], ['apply', 12], ['answer', 12], ['publish', 1], ['deleteDraft', 1], ['edit', 1], ['remove', 1], ['cut', 1], ['restore', 1], ['reload', 1], ['cold', 2], ['keep', 1]],
  'nested, deleted and cold': [['type', 12], ['paragraph', 2], ['erase', 2], ['retype', 1], ['mark', 1], ['save', 6], ['refresh', 2], ['deliver', 12], ['apply', 12], ['answer', 12], ['publish', 1], ['deleteDraft', 1], ['edit', 2], ['remove', 1], ['cut', 1], ['bold', 1], ['restore', 1], ['reload', 1], ['cold', 2], ['keep', 1]],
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

function opsFor(seed: number, mode: Mode, length = 70): { servers: number, ops: Op[] } {
  const next = random(seed)
  const total = WEIGHTS[mode].reduce((sum, [, weight]) => sum + weight, 0)
  const ops = Array.from({ length }, () => {
    let roll = next() * total
    const [kind] = WEIGHTS[mode].find(([, weight]) => (roll -= weight) < 0)!
    return { kind, at: Math.floor(next() * 3), pick: Math.floor(next() * 1000) }
  })
  return { servers: 2 + Math.floor(next() * 2), ops }
}

async function play(servers: number, ops: Op[], mode: Mode, verbose = false) {
  seedRandom(ops.length * 7919 + servers)
  const world = createWorld(mode.startsWith('nested') ? { live: { html: NESTED, version: 1 } } : {})
  world.verbose = verbose
  for (let index = 0; index < servers; index++) {
    world.start(index)
  }
  for (const op of ops) {
    await world.run(op)
    await tick()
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
  return { found, trace: world.trace }
}

async function shrink(servers: number, ops: Op[], mode: Mode) {
  let kept = ops
  for (let index = kept.length - 1; index >= 0; index--) {
    const fewer = [...kept.slice(0, index), ...kept.slice(index + 1)]
    if ((await play(servers, fewer, mode)).found.length) {
      kept = fewer
    }
  }
  return kept
}

const CI_SEEDS = [...Array.from({ length: 150 }, (_, index) => index + 1), 161, 898, 1510, 1589, 3885, 3969]

const NESTED_SEEDS = Array.from({ length: 150 }, (_, index) => index + 1)

describe.each([['paragraphs', 'flat', CI_SEEDS], ['nested blocks, block types, marks and erasing', 'nested', NESTED_SEEDS]] as const)('a field\'s shared text of %s on two or three servers, under random typing, saves, refusals, Redis delays and writes from outside', (_, mode, seeds) => {
  test.each(seeds)('keeps every word once in every server and the stored HTML, but words removed and typing a change from outside or a keep replaced, and brings none back (seed %i)', async (seed) => {
    const { servers, ops } = opsFor(seed, mode)
    const { found } = await play(servers, ops, mode)
    if (found.length) {
      const replay = await play(servers, await shrink(servers, ops, mode), mode)
      expect({ seed, found, trace: replay.trace }).toEqual({ seed, found: [], trace: [] })
    }
  }, 60_000)
})

const DELETED_SEEDS = Array.from({ length: 60 }, (_, index) => index + 1)

describe.each([['paragraphs', 'flat, deleted and cold'], ['nested blocks, block types, marks and erasing', 'nested, deleted and cold']] as const)('a field\'s shared text of %s whose draft is permanently deleted, and whose every server unloads and opens it cold, among the same random steps', (_, mode) => {
  test.each(DELETED_SEEDS)('never brings back a word that existed only in a deleted draft, and keeps every other word once (seed %i)', async (seed) => {
    const { servers, ops } = opsFor(seed, mode)
    const { found } = await play(servers, ops, mode)
    if (found.length) {
      const replay = await play(servers, await shrink(servers, ops, mode), mode)
      expect({ seed, found, trace: replay.trace }).toEqual({ seed, found: [], trace: [] })
    }
  }, 60_000)
})

test('a seed plays out the same way every time', async () => {
  const runs = []
  for (let run = 0; run < 3; run++) {
    const { servers, ops } = opsFor(1083, 'flat')
    runs.push((await play(servers, ops, 'flat')).trace.join('\n'))
  }

  expect(new Set(runs).size).toBe(1)
}, 60_000)

describe.runIf(process.env.MODEL_SEEDS || process.env.MODEL_SHRINK || process.env.MODEL_REPLAY)('exploring seeds', () => {
  const print = (...parts: unknown[]) => appendFileSync(process.env.MODEL_OUT ?? 'model-out.txt', `${parts.join(' ')}\n`)
  test('prints each failing seed, or the minimal trace of one', async () => {
    const mode: Mode = process.env.MODEL_NESTED ? 'nested' : 'flat'
    if (process.env.MODEL_REPLAY) {
      const { servers, ops } = JSON.parse(readFileSync(process.env.MODEL_REPLAY, 'utf8').slice(readFileSync(process.env.MODEL_REPLAY, 'utf8').indexOf('{')))
      for (let attempt = 0; attempt < 50; attempt++) {
        const replay = await play(servers, ops, mode, true)
        if (replay.found.length) {
          print(JSON.stringify({ found: replay.found, trace: replay.trace }, null, 1))
          return
        }
      }
      return
    }
    if (process.env.MODEL_SHRINK) {
      const seed = Number(process.env.MODEL_SHRINK)
      const { servers, ops } = opsFor(seed, mode)
      let kept = ops
      for (let round = 0; round < 3; round++) {
        for (let index = kept.length - 1; index >= 0; index--) {
          const fewer = [...kept.slice(0, index), ...kept.slice(index + 1)]
          for (let attempt = 0; attempt < 4; attempt++) {
            if ((await play(servers, fewer, mode)).found.length) {
              kept = fewer
              break
            }
          }
        }
      }
      for (let attempt = 0; attempt < 50; attempt++) {
        const replay = await play(servers, kept, mode, true)
        if (replay.found.length) {
          print(JSON.stringify({ seed, servers, ops: kept, found: replay.found, trace: replay.trace }, null, 1))
          return
        }
      }
      return
    }
    const [from, to] = process.env.MODEL_SEEDS!.split('-').map(Number)
    const seeds = process.env.MODEL_SEEDS!.includes(',') ? process.env.MODEL_SEEDS!.split(',').map(Number) : Array.from({ length: to! - from! + 1 }, (_, index) => from! + index)
    const failing: number[] = []
    for (const seed of seeds) {
      const { servers, ops } = opsFor(seed, mode)
      const { found } = await play(servers, ops, mode)
      if (found.length) {
        failing.push(seed)
        print('SEED', seed, JSON.stringify(found).slice(0, 300))
      }
    }
    print('FAILING', failing.length, 'of', seeds.length, JSON.stringify(failing))
  }, 3_600_000)
})
