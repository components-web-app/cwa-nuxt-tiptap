// Keeps, in Redis, which user owns each editor ID of one text's history: an ID is claimed once, by the first user to name it, taken back only from the user named, and the owners last a week past the last claim, seed or read for a save.
import type { Redis } from '../owner/ports'

export const AUTHORS_MS = 7 * 24 * 3_600_000

export const SERVER_USER = 'cwa:server'

export type AuthorEntry = [clientId: number, user: string]

export function createAuthors({ redis, key }: { redis: Pick<Redis, 'hsetnx' | 'hset' | 'hget' | 'hdel' | 'hmget' | 'pexpire'>, key: string }) {
  async function take(ids: number[], user: string) {
    const won: number[] = []
    const owned = await Promise.all(ids.map(async (id) => {
      if (await redis.hsetnx(key, String(id), user) === 1) {
        won.push(id)
        return true
      }
      return await redis.hget(key, String(id)) === user
    }))
    await redis.pexpire(key, AUTHORS_MS)
    return owned.every(Boolean) ? won : undefined
  }

  return {
    take,
    claim: async (ids: number[], user: string) => !!await take(ids, user),
    async forget(id: number, user: string) {
      await redis.hget(key, String(id)) === user && await redis.hdel(key, String(id))
    },
    owner: (id: number) => redis.hget(key, String(id)),
    async seed(entries: AuthorEntry[]) {
      if (!entries.length) {
        return
      }
      await redis.hset(key, ...entries.flatMap(([id, user]) => [String(id), user]))
      await redis.pexpire(key, AUTHORS_MS)
    },
    async entries(clients: number[]): Promise<AuthorEntry[]> {
      if (!clients.length) {
        return []
      }
      const users = await redis.hmget(key, ...clients.map(String))
      await redis.pexpire(key, AUTHORS_MS)
      return clients.flatMap((id, at): AuthorEntry[] => users[at] ? [[id, users[at]!]] : [])
    },
  }
}

export type Authors = ReturnType<typeof createAuthors>
