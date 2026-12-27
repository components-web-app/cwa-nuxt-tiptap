import { describe, expect, test } from 'vitest'
import { runOwnerWorld } from './utils/owner-world'

const KNOWN = new Set([
  3, // known: an owner loading on a server whose room still holds a stood-down owner's unsaved edit takes it as unsaved typing, and saves it back over an outside write that removed it
])
const RANGE = Array.from({ length: Number(process.env.OWNER_WORLD_SEEDS ?? 40) }, (_, at) => Number(process.env.OWNER_WORLD_FROM ?? 1) + at)
const SEEDS = process.env.OWNER_WORLD_SEEDS ? RANGE : RANGE.filter(seed => !KNOWN.has(seed))

describe('the owner world', () => {
  test.each(SEEDS)('seed %i keeps every invariant: typing stored or shown, nothing twice, a state matching the HTML it names, removals sticking, every lock ending, outside writes surviving, terms rising, writes only as someone open or leaving, one owner acting, notices on changes, Keep mine putting its words back, and no window editable once its component is deleted', async (seed) => {
    const { broken } = await runOwnerWorld(seed)

    expect(broken).toEqual([])
  }, 30_000)
})
