// Chooses the history a text's room loads: the target's row, else the other version's, else a seed from the HTML, and a fresh seed once a row passes 1 MB with nobody connected.
import type { Row } from '../text/state-row'

export const COMPACT_BYTES = 1_048_576

export type Lineage = { load: Row } | { seed: { gen: number, lineage: string } }

export function lineageFor({ target, other, gens = [], present, newLineage }: { target: Row | undefined, other: Row | undefined, gens?: number[], present: boolean, newLineage: () => string }): Lineage {
  const row = target ?? other
  if (row && (present || row.y.length <= COMPACT_BYTES)) {
    return { load: row }
  }
  const named = [...gens, ...(row ? [row.gen] : [])]
  return { seed: { gen: named.length ? Math.max(...named) + 1 : 0, lineage: newLineage() } }
}
