// Finds the servers whose presence key in Redis names windows on a text, whether or not the owner has heard their presence yet.
import type { Redis } from './ports'

const GLOB = /[*?[\]\\]/g

export async function keyedServers(redis: Redis, prefix: string) {
  const keys = new Set<string>()
  let cursor = '0'
  do {
    const [next, found] = await redis.scan(cursor, 'MATCH', `${prefix.replace(GLOB, '\\$&')}*`, 'COUNT', 1000)
    found.forEach(key => keys.add(key))
    cursor = next
  } while (cursor !== '0')
  const values = await Promise.all([...keys].map(key => redis.get(key)))
  return [...keys].filter((_, at) => values[at] !== null && values[at] !== '{}').map(key => key.slice(prefix.length))
}
