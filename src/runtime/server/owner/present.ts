// Finds the servers whose presence key in Redis names windows on a text, whether or not the owner has heard their presence yet, the gens of the rooms those windows are in, and the newest gen a text's room was opened at.
import { parseRoom } from '../../co-editing/room-name'
import { MAX_GEN } from '../text/state-row'
import { namesOf } from './names'
import type { Text } from './names'
import type { Redis } from './ports'

const GLOB = /[*?[\]\\]/g

async function present(redis: Redis, prefix: string) {
  const keys = new Set<string>()
  let cursor = '0'
  do {
    const [next, found] = await redis.scan(cursor, 'MATCH', `${prefix.replace(GLOB, '\\$&')}*`, 'COUNT', 1000)
    found.forEach(key => keys.add(key))
    cursor = next
  } while (cursor !== '0')
  const values = await Promise.all([...keys].map(key => redis.get(key)))
  return [...keys].flatMap((key, at) => values[at] !== null && values[at] !== '{}' ? [[key, values[at]!] as const] : [])
}

export const keyedServers = async (redis: Redis, prefix: string) => (await present(redis, prefix)).map(([key]) => key.slice(prefix.length))

function roomsOf(value: string): string[] {
  try {
    return Object.values(JSON.parse(value))
  }
  catch {
    return []
  }
}

export const presentGens = async (redis: Redis, prefix: string) => (await present(redis, prefix)).flatMap(([, value]) => roomsOf(value).flatMap(room => parseRoom(room)?.gen ?? [])).filter(gen => gen < MAX_GEN)

export async function rememberedGen(redis: Pick<Redis, 'get'>, text: Text) {
  const gen = Number(await redis.get(namesOf(text).gen) ?? -1)
  return Number.isSafeInteger(gen) && gen < MAX_GEN ? gen : -1
}
