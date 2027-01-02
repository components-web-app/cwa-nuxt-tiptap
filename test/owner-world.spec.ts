import { describe, expect, test } from 'vitest'
import { runOwnerWorld } from './utils/owner-world'

const KNOWN = new Set<number>([])
const RANGE = Array.from({ length: Number(process.env.OWNER_WORLD_SEEDS ?? 40) }, (_, at) => Number(process.env.OWNER_WORLD_FROM ?? 1) + at)
const REGRESSIONS = [66, 154, 322, 356, 515, 594, 606, 652, 741, 744, 801, 900]
const SEEDS = process.env.OWNER_WORLD_SEEDS ? RANGE : [...RANGE.filter(seed => !KNOWN.has(seed)), ...REGRESSIONS]
const TERM_RESETS = process.env.OWNER_WORLD_TERM_RESETS === '1'
const TERM_RESET_REGRESSIONS = [795]

describe('the owner world', () => {
  test.each(SEEDS)('seed %i keeps every invariant: typing stored or shown, nothing twice, a state matching the HTML it names, a row holding only what its room held or an op\'s stored edit, removals sticking, every lock ending, outside writes surviving, terms rising, writes only as someone open or leaving, one owner acting, notices on changes, Keep mine putting back every word it kept once and no deleted draft, the conflict message at an unlock only for unsaved words the room lost, and no window editable once its component is deleted', async (seed) => {
    const { broken } = await runOwnerWorld(seed, 120, { termResets: TERM_RESETS })

    expect(broken).toEqual([])
  }, 30_000)
})

describe.skipIf(!!process.env.OWNER_WORLD_SEEDS)('the owner world whose Redis loses its term counter while the relays hold on', () => {
  test.each([...RANGE.slice(0, 10), ...TERM_RESET_REGRESSIONS])('seed %i keeps every invariant', async (seed) => {
    const { broken } = await runOwnerWorld(seed, 120, { termResets: true })

    expect(broken).toEqual([])
  }, 30_000)
})
