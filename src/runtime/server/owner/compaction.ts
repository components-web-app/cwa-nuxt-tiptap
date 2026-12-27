// Rebuilds a text's history from its HTML once it passes 1 MB, on a load after the text was let go with nobody on it: marked as it is let go, taken by the next load, and written as the next generation of a new lineage.
import type { Row } from '../text/state-row'
import { DELETE } from './lease'
import type { Redis } from './ports'

export const COMPACT_BYTES = 1_048_576
const MARKED = 'compact'
const MARK_MS = 30 * 24 * 60 * 60_000

export async function markForCompaction({ redis, key, y }: { redis: Pick<Redis, 'set'>, key: string, y: Uint8Array }) {
  y.length > COMPACT_BYTES && await redis.set(key, MARKED, 'PX', MARK_MS).catch(() => null)
}

export async function compactOnLoad({ redis, key, history, fenced, seed, html, newLineage, write, reread }: {
  redis: Pick<Redis, 'eval'>
  key: string
  history: { y: Uint8Array, gen: number }
  fenced: Row | undefined
  seed: () => Uint8Array
  html: (y: Uint8Array) => string | null
  newLineage: () => string
  write: (y: Uint8Array, gen: number, lineage: string) => Promise<Row | undefined>
  reread: () => Promise<Row | undefined>
}): Promise<{ y: Uint8Array, gen: number, lineage: string, row: Row } | 'failed' | undefined> {
  if (history.y.length <= COMPACT_BYTES || await redis.eval(DELETE, 1, key, MARKED).catch(() => 0) !== 1) {
    return undefined
  }
  const y = seed()
  if (html(y) !== html(history.y)) {
    return undefined
  }
  const made = { y, gen: history.gen + 1, lineage: newLineage() }
  const row = await write(made.y, made.gen, made.lineage)
  if (row) {
    return { ...made, row }
  }
  const now = await reread().catch(() => undefined)
  if (now?.lineage === made.lineage) {
    return { ...made, row: now }
  }
  return now && now.version === fenced?.version ? undefined : 'failed'
}
