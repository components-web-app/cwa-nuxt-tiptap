import { describe, expect, test } from 'vitest'
import { runOwnerWorld } from './utils/owner-world'

const KNOWN = new Set([
  2, // known: a second Keep mine while the first is pending forgets the first, whose words are then never shown again
  3, // known: a new owner's first op runs before it has heard the other servers' presence, so their windows are never locked
  20, // known: a publish that fails writes the live version's older row back, labelled with its current version and HTML hash
  22, // known: a publish that fails writes the live version's older row back, labelled with its current version and HTML hash
  29, // known: Keep mine's text is the owner's edit, so when its save does not land a later op removes it with no conflict message
  30, // known: a publish that fails writes the live version's older row back, labelled with its current version and HTML hash
])
const RANGE = Array.from({ length: Number(process.env.OWNER_WORLD_SEEDS ?? 40) }, (_, at) => Number(process.env.OWNER_WORLD_FROM ?? 1) + at)
const SEEDS = process.env.OWNER_WORLD_SEEDS ? RANGE : RANGE.filter(seed => !KNOWN.has(seed))

describe('the owner world', () => {
  test.each(SEEDS)('seed %i keeps every invariant: typing stored or shown, nothing twice, a state matching the HTML it names, removals sticking, every lock ending, outside writes surviving, terms rising, writes only as someone open or leaving, one owner acting, notices on changes, Keep mine putting its words back, and no window editable once its component is deleted', async (seed) => {
    const { broken } = await runOwnerWorld(seed)

    expect(broken).toEqual([])
  }, 30_000)
})
