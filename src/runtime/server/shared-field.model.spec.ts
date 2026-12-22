import { appendFileSync } from 'node:fs'
import { describe, expect, test } from 'vitest'
import { createWorld, tick } from '../../../test/utils/shared-field-world'
import type { Kind, Op } from '../../../test/utils/shared-field-world'

const WEIGHTS: [Kind, number][] = [['type', 12], ['paragraph', 2], ['save', 6], ['refresh', 2], ['deliver', 12], ['apply', 12], ['answer', 12], ['publish', 1], ['edit', 1], ['remove', 1], ['cut', 1], ['restore', 1], ['reload', 1]]

function random(seed: number) {
  let value = seed >>> 0 || 1
  return () => {
    value ^= value << 13
    value ^= value >>> 17
    value ^= value << 5
    return (value >>> 0) / 2 ** 32
  }
}

function opsFor(seed: number, length = 70): { servers: number, ops: Op[] } {
  const next = random(seed)
  const total = WEIGHTS.reduce((sum, [, weight]) => sum + weight, 0)
  const ops = Array.from({ length }, () => {
    let roll = next() * total
    const [kind] = WEIGHTS.find(([, weight]) => (roll -= weight) < 0)!
    return { kind, at: Math.floor(next() * 3), pick: Math.floor(next() * 1000) }
  })
  return { servers: 2 + Math.floor(next() * 2), ops }
}

async function play(servers: number, ops: Op[], verbose = false) {
  const world = createWorld()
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

async function shrink(servers: number, ops: Op[]) {
  let kept = ops
  for (let index = kept.length - 1; index >= 0; index--) {
    const fewer = [...kept.slice(0, index), ...kept.slice(index + 1)]
    if ((await play(servers, fewer)).found.length) {
      kept = fewer
    }
  }
  return kept
}

const CI_SEEDS = [...Array.from({ length: 150 }, (_, index) => index + 1), 161, 898, 1510, 1589, 3885, 3969]

describe('a field\'s shared text on two or three servers, under random typing, saves, refusals, Redis delays and writes from outside', () => {
  test.each(CI_SEEDS)('keeps every word typed once in every server and the stored HTML, except words an outside write removed (seed %i)', async (seed) => {
    const { servers, ops } = opsFor(seed)
    const { found } = await play(servers, ops)
    if (found.length) {
      const replay = await play(servers, await shrink(servers, ops))
      expect({ seed, found, trace: replay.trace }).toEqual({ seed, found: [], trace: [] })
    }
  }, 60_000)
})

describe.runIf(process.env.MODEL_SEEDS || process.env.MODEL_SHRINK)('exploring seeds', () => {
  const print = (...parts: unknown[]) => appendFileSync(process.env.MODEL_OUT ?? 'model-out.txt', `${parts.join(' ')}\n`)
  test('prints each failing seed, or the minimal trace of one', async () => {
    if (process.env.MODEL_SHRINK) {
      const seed = Number(process.env.MODEL_SHRINK)
      const { servers, ops } = opsFor(seed)
      let kept = ops
      for (let round = 0; round < 3; round++) {
        for (let index = kept.length - 1; index >= 0; index--) {
          const fewer = [...kept.slice(0, index), ...kept.slice(index + 1)]
          for (let attempt = 0; attempt < 4; attempt++) {
            if ((await play(servers, fewer)).found.length) {
              kept = fewer
              break
            }
          }
        }
      }
      for (let attempt = 0; attempt < 50; attempt++) {
        const replay = await play(servers, kept, true)
        if (replay.found.length) {
          print(JSON.stringify({ seed, servers, found: replay.found, trace: replay.trace }, null, 1))
          return
        }
      }
      return
    }
    const [from, to] = process.env.MODEL_SEEDS!.split('-').map(Number)
    const failing: number[] = []
    for (let seed = from!; seed <= to!; seed++) {
      const { servers, ops } = opsFor(seed)
      const { found } = await play(servers, ops)
      if (found.length) {
        failing.push(seed)
        print('SEED', seed, JSON.stringify(found).slice(0, 300))
      }
    }
    print('FAILING', failing.length, 'of', to! - from! + 1, JSON.stringify(failing))
  }, 3_600_000)
})
