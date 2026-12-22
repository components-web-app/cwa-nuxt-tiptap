import { appendFileSync, readFileSync } from 'node:fs'
import { describe, expect, test } from 'vitest'
import { createWorld, NESTED, tick } from '../../../test/utils/shared-field-world'
import type { Kind, Op } from '../../../test/utils/shared-field-world'

type Mode = 'flat' | 'nested'
const WEIGHTS: Record<Mode, [Kind, number][]> = {
  flat: [['type', 12], ['paragraph', 2], ['save', 6], ['refresh', 2], ['deliver', 12], ['apply', 12], ['answer', 12], ['publish', 1], ['edit', 1], ['remove', 1], ['cut', 1], ['restore', 1], ['reload', 1]],
  nested: [['type', 12], ['paragraph', 2], ['erase', 2], ['retype', 1], ['mark', 1], ['save', 6], ['refresh', 2], ['deliver', 12], ['apply', 12], ['answer', 12], ['publish', 1], ['edit', 2], ['remove', 1], ['cut', 1], ['bold', 1], ['restore', 1], ['reload', 1]],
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
  const world = createWorld(mode === 'nested' ? { live: { html: NESTED, version: 1 } } : {})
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

const TYPED_INTO_A_REMOVED_BLOCK = [21, 70, 77, 103, 105, 109, 123, 130]

const NESTED_SEEDS = [...Array.from({ length: 150 }, (_, index) => index + 1).filter(seed => !TYPED_INTO_A_REMOVED_BLOCK.includes(seed)), 245]

describe.each([['paragraphs', 'flat', CI_SEEDS], ['nested blocks, block types, marks and erasing', 'nested', NESTED_SEEDS]] as const)('a field\'s shared text of %s on two or three servers, under random typing, saves, refusals, Redis delays and writes from outside', (_, mode, seeds) => {
  test.each(seeds)('keeps every word once in every server and the stored HTML, but words removed, and brings none back (seed %i)', async (seed) => {
    const { servers, ops } = opsFor(seed, mode)
    const { found } = await play(servers, ops, mode)
    if (found.length) {
      const replay = await play(servers, await shrink(servers, ops, mode), mode)
      expect({ seed, found, trace: replay.trace }).toEqual({ seed, found: [], trace: [] })
    }
  }, 60_000)
})

describe('a field\'s shared text of nested blocks, when a change from outside removes a block while another server types in it', () => {
  test.each(TYPED_INTO_A_REMOVED_BLOCK)('loses only the words typed before that server received the change (seed %i)', async (seed) => {
    const { servers, ops } = opsFor(seed, 'nested')
    const { found } = await play(servers, ops, 'nested')

    expect([found.length > 0, found.filter(problem => !problem.endsWith('typed while a change from outside that removed a block was on its way, or not yet on every server when it was made'))]).toEqual([true, []])
  }, 60_000)
})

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
        const other = found.filter(problem => !problem.endsWith('or not yet on every server when it was made'))
        print(other.length ? 'SEED' : 'KNOWN', seed, JSON.stringify(other.length ? other : found).slice(0, 300))
      }
    }
    print('FAILING', failing.length, 'of', seeds.length, JSON.stringify(failing))
  }, 3_600_000)
})
