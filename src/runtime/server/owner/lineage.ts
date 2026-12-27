// Chooses the history a text's room loads and its generation: the target's row, else the other version's, else a seed from the HTML, a fresh seed once a row passes 1 MB with nobody connected, and a generation above the other row's when their lineages differ.
import type { Row } from '../text/state-row'

export const COMPACT_BYTES = 1_048_576

export type Lineage = { load: Row, gen: number } | { seed: { gen: number, lineage: string } }

export function lineageFor({ target, other, gens = [], present, newLineage }: { target: Row | undefined, other: Row | undefined, gens?: number[], present: boolean, newLineage: () => string }): Lineage {
  const row = target ?? other
  if (row && (present || row.y.length <= COMPACT_BYTES)) {
    const apart = other && other.lineage !== row.lineage && other.gen >= row.gen
    return { load: row, gen: apart ? other.gen + 1 : row.gen }
  }
  const named = [...gens, ...(row ? [row.gen] : [])]
  return { seed: { gen: named.length ? Math.max(...named) + 1 : 0, lineage: newLineage() } }
}
