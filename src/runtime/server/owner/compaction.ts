// Rebuilds a text's history from its saved HTML once it passes 1 MB, under a Redis key that holds joins back while it runs, and writes it as the next generation of a new lineage.
import type { OwnerTexts, TextRoom } from './core'
import { DELETE } from './lease'
import type { Redis } from './ports'

export const COMPACT_BYTES = 1_048_576
export const COMPACTING_MS = 10_000

export async function compact({ redis, key, server, room, texts, newLineage, write }: { redis: Pick<Redis, 'set' | 'eval'>, key: string, server: string, room: TextRoom, texts: Pick<OwnerTexts, 'seed'>, newLineage: () => string, write: (y: Uint8Array, gen: number, lineage: string) => Promise<boolean> }) {
  if (room.saved.y.length <= COMPACT_BYTES) {
    return false
  }
  const mine = `${server}:${room.name}`
  if (await redis.set(key, mine, 'PX', COMPACTING_MS, 'NX').catch(() => null) !== 'OK') {
    return false
  }
  try {
    return await write(texts.seed(room.saved.html), room.gen + 1, newLineage())
  }
  finally {
    await redis.eval(DELETE, 1, key, mine).catch(() => {})
  }
}
