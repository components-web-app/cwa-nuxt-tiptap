// Plans a text's load from what the API stores and the gens the servers know, a window's counted only once a gen is known, and a window's or an unusable row's only up to one above the newest Redis remembers or a usable row names, and a row of another lineage than the other version's loaded on a gen above all of those: the version its saves go to, with its stored row that can't be used, the history its room loads, and whether that history needs an outside op to match the stored HTML; and the gen one above every gen known, where a history of its own starts.
import type { Row, Unread } from '../text/state-row'
import type { Html, Target } from './core'
import { lineageFor } from './lineage'
import type { Lineage } from './lineage'
import { staleRow } from './stale-row'

type Item = Record<string, any>

export interface Found {
  live: { iri: string, item: Item }
  draft?: { iri: string, item: Item }
  liveRow?: Row
  draftRow?: Row
  liveUnread?: Unread
  draftUnread?: Unread
}

export interface LoadPlan { target: Target, history: Lineage, outside: boolean }

const htmlOf = (item: Item, field: string) => (item[field] ?? null) as Html
const versionOf = (item: Item) => Number(item._metadata?.version)

export const boundOf = (gens: number[]) => Math.max(-1, ...gens) + 1

export function planLoad({ found, field, hash, newLineage, remembered = -1, present = [] }: { found: Found, field: string, hash: (html: Html) => string, newLineage: () => string, remembered?: number, present?: number[] }): LoadPlan {
  const { live, draft, liveRow, draftRow, liveUnread, draftUnread } = found
  const target: Target = draft
    ? { iri: draft.iri, draft: true, publishable: true, version: versionOf(draft.item), html: htmlOf(draft.item, field), row: draftRow, unread: draftUnread }
    : { iri: live.iri, draft: false, publishable: live.item._metadata?.publishable !== undefined, version: versionOf(live.item), html: htmlOf(live.item, field), row: liveRow, unread: liveUnread }
  const usable = [...remembered >= 0 ? [remembered] : [], ...[liveRow, draftRow].flatMap(row => row ? [row.gen] : [])]
  const bound = boundOf(usable)
  const known = [...usable, ...[liveUnread, draftUnread].flatMap(row => row ? [Math.min(row.gen, bound)] : [])]
  const history = lineageFor({ target: target.row, unread: !!target.unread, other: draft ? liveRow : undefined, gens: known.length ? [...known, ...present.filter(gen => gen <= bound)] : [], above: bound, newLineage })
  const outside = 'load' in history && (history.load === target.row ? staleRow(history.load, target, hash) : history.load.htmlHash !== hash(target.html))
  return { target, history, outside }
}
