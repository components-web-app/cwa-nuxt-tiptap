// Rebuilds a text's history from its stored HTML once it passes 1 MB, under a Redis key that holds joins back while it runs, and writes it as the next generation of a new lineage.
import type { OwnerTexts } from './core'
import { DELETE } from './lease'
import type { Redis } from './ports'

export const COMPACT_BYTES = 1_048_576
export const COMPACTING_MS = 10_000

export async function compact({ redis, key, holder, history, texts, newLineage, write }: { redis: Pick<Redis, 'set' | 'eval'>, key: string, holder: string, history: { y: Uint8Array, gen: number, html: string | null }, texts: Pick<OwnerTexts, 'seed'>, newLineage: () => string, write: (y: Uint8Array, gen: number, lineage: string) => Promise<boolean> }) {
  if (history.y.length <= COMPACT_BYTES) {
    return undefined
  }
  if (await redis.set(key, holder, 'PX', COMPACTING_MS, 'NX').catch(() => null) !== 'OK') {
    return undefined
  }
  try {
    const made = { y: texts.seed(history.html), gen: history.gen + 1, lineage: newLineage() }
    return await write(made.y, made.gen, made.lineage) ? made : undefined
  }
  finally {
    await redis.eval(DELETE, 1, key, holder).catch(() => {})
  }
}
