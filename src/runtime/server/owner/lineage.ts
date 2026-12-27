// Chooses the history a text's room loads and its generation: the target's row, else the other version's, else a seed from the HTML, and a generation above the other row's when their lineages differ.
import type { Row } from '../text/state-row'

export type Lineage = { load: Row, gen: number } | { seed: { gen: number, lineage: string } }

export function lineageFor({ target, other, gens = [], newLineage }: { target: Row | undefined, other: Row | undefined, gens?: number[], newLineage: () => string }): Lineage {
  const row = target ?? other
  if (row) {
    const apart = other && other.lineage !== row.lineage && other.gen >= row.gen
    return { load: row, gen: apart ? other.gen + 1 : row.gen }
  }
  return { seed: { gen: gens.length ? Math.max(...gens) + 1 : 0, lineage: newLineage() } }
}
