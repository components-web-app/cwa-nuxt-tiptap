// Loads a text for a new term: reads what the API stores, with a row on a gen below the one Redis remembers read as unusable, takes a term above every row's, fences each row, seeds a row when none can be used or loads the row another created first, compacts a history over 1 MB, remembers its gen in Redis, and opens the text's one room with it, put in through its room entry, its saved HTML the target's in whatever form the API stored it when the room holds that text, going no further once its term ends and closing a room it opened.
import * as Y from 'yjs'
import type { DeletedAt, OpRan } from '../../co-editing/protocol'
import { roomName } from '../../co-editing/room-name'
import type { Written } from '../saving/api-writes'
import { forkOf } from '../text/fork'
import type { RoomEntry } from '../text/room-entry'
import type { Row, Unread } from '../text/state-row'
import type { Fresh, Html, OwnerTexts, Saved, Target, TextRoom } from './core'
import type { Fenced } from './fence'
import { planLoad } from './load-rule'
import type { Found } from './load-rule'
import type { Text } from './names'
import type { DirectRoom, OpenRoom } from './ports'
import type { Reads } from './reads'
import type { Term } from './term'

export interface Loaded { room: TextRoom, direct: DirectRoom, outside?: Extract<Fresh, { gone: false }>, compactedFrom?: string }

export type NotLoaded = 'gone' | 'higher' | 'failed' | 'stopped'

export interface LoadDeps {
  text: Text
  server: string
  texts: OwnerTexts
  entry: Pick<RoomEntry, 'load'>
  reads: Reads
  openRoom: OpenRoom
  newLineage: () => string
  ops: { seen: (ops: number, deletes?: readonly DeletedAt[], ran?: readonly OpRan[]) => void, ops: () => number, kept: () => DeletedAt[], ran: () => OpRan[] }
  gens: { remembered: () => Promise<number>, present: () => Promise<number[]>, remember: (gen: number) => Promise<unknown> }
  raise: (rowTerms: number[]) => Promise<number>
  fence: (iri: string, row: Row, gen?: number) => Promise<Fenced>
  compact: (target: Target, history: { y: Uint8Array, gen: number }) => Promise<{ y: Uint8Array, gen: number, lineage: string, row: Row } | 'failed' | undefined>
  term: Pick<Term, 'check'>
}

export function savedOf(y: Uint8Array, texts: OwnerTexts, stored?: Html): Saved {
  const doc = forkOf(y)
  const html = texts.toHtml(doc)
  const saved = { y, snapshot: Y.snapshot(doc), html: stored !== undefined && texts.same(html, stored) ? stored : html }
  doc.destroy()
  return saved
}

async function winnerOf(reads: Reads, iri: string, written: Written) {
  if (written.is === 'answered') {
    return reads.rowOf(iri)
  }
  return written.is === 'unknown' && written.fresh && !written.fresh.gone ? written.fresh.row : undefined
}

export async function loadText(deps: LoadDeps): Promise<Loaded | NotLoaded> {
  const { text, server, texts, reads } = deps
  const live = await reads.fresh(text.iri)
  if (live.gone) {
    return 'gone'
  }
  const draftIri = (live.item as Record<string, unknown>).draftResource
  const draft = typeof draftIri === 'string' ? await reads.fresh(draftIri) : undefined
  const drafted = draft && !draft.gone ? draft : undefined
  const floor = await deps.gens.remembered()
  const usable = ({ row, unread }: { row?: Row, unread?: Unread }) => row && row.gen < floor ? { unread: { iri: row.iri, version: row.version, gen: row.gen } } : { row, unread }
  const [liveRead, draftRead] = [usable(live), drafted && usable(drafted)]
  const found: Found = { live: { iri: text.iri, item: live.item as Record<string, unknown> }, liveRow: liveRead.row, liveUnread: liveRead.unread, ...(drafted && { draft: { iri: drafted.iri, item: drafted.item as Record<string, unknown> }, draftRow: draftRead!.row, draftUnread: draftRead!.unread }) }
  const rows = [found.liveRow, found.draftRow].filter((row): row is Row => !!row)
  const term = await deps.raise(rows.map(row => row.term))
  rows.forEach(row => deps.ops.seen(row.ops, row.deletes, row.ran))
  const plan = planLoad({ found, field: text.field, hash: texts.hash, newLineage: deps.newLineage, remembered: floor, present: await deps.gens.present() })
  const loading = 'load' in plan.history ? plan.history.load : undefined
  for (const [iri, row] of [[text.iri, found.liveRow], [drafted?.iri, found.draftRow]] as const) {
    if (!row || !iri) {
      continue
    }
    const fenced = await deps.fence(iri, row, row === loading && 'gen' in plan.history ? plan.history.gen : undefined)
    if (!('row' in fenced)) {
      return 'higher' in fenced ? 'higher' : 'failed'
    }
    plan.target.row === row && (plan.target.row = fenced.row)
  }
  let { gen, lineage } = 'seed' in plan.history ? plan.history.seed : { gen: plan.history.gen, lineage: plan.history.load.lineage }
  let y = loading?.y ?? texts.seed(plan.target.html)
  if ('seed' in plan.history) {
    const written = await reads.sendRow(plan.target, { y, gen, lineage, term, server, ops: deps.ops.ops(), deletes: deps.ops.kept(), ran: deps.ops.ran() }, texts.hash(plan.target.html))
    const made = reads.writtenRow(written)
    const winner = made ? undefined : await winnerOf(reads, plan.target.iri, written)
    const fenced = winner && await deps.fence(plan.target.iri, winner)
    if (!made && !(fenced && 'row' in fenced)) {
      return fenced && 'higher' in fenced ? 'higher' : 'failed'
    }
    plan.target.row = made ?? (fenced as { row: Row }).row
    made || ({ y, gen, lineage } = plan.target.row!)
  }
  const compacted = loading && !plan.outside ? await deps.compact(plan.target, { y, gen }) : undefined
  if (compacted === 'failed') {
    return 'failed'
  }
  const compactedFrom = compacted ? roomName({ site: text.site, iri: text.iri, field: text.field, gen }) : undefined
  if (compacted) {
    ({ y, gen, lineage } = compacted)
    plan.target.row = compacted.row
  }
  deps.term.check()
  await deps.gens.remember(gen)
  const name = roomName({ site: text.site, iri: text.iri, field: text.field, gen })
  const direct = await deps.openRoom(name)
  try {
    await deps.entry.load(direct, y)
    deps.term.check()
  }
  catch (error) {
    direct.disconnect().catch(() => {})
    throw error
  }
  const room: TextRoom = { text, name, gen, lineage, doc: direct.document!, target: plan.target, saved: savedOf(y, texts, plan.target.html) }
  return { room, direct, outside: plan.outside ? { ...(drafted ?? live), row: plan.target.row } : undefined, compactedFrom }
}
