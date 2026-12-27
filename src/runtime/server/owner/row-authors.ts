// Carries who owns each editor ID of a text's history between Redis and its rows, for one generation: a state's owners as its row names them, a row's owners put back, the IDs the servers write with kept for the servers, and the owners the server knows put back in Redis.
import * as Y from 'yjs'
import { createAuthors, SERVER_USER } from '../access/authors'
import type { AuthorEntry } from '../access/authors'
import { pruneAuthors } from '../text/state-blob'
import type { Authors } from '../text/state-blob'
import { namesOf } from './names'
import type { Text } from './names'
import type { Redis } from './ports'

export const clientsOf = (y: Uint8Array) => Y.decodeStateVector(Y.encodeStateVectorFromUpdate(y))

export const newIn = (doc: Y.Doc, update: Uint8Array) => [...clientsOf(update).keys()].filter(client => Y.getState(doc.store, client) === 0)

export function rowAuthors({ redis, text, known }: { redis: Pick<Redis, 'hsetnx' | 'hset' | 'hget' | 'hdel' | 'hmget' | 'pexpire'>, text: Text, known?: Map<number, Map<number, string>> }) {
  return (gen: number) => {
    const authors = createAuthors({ redis, key: namesOf(text).authors(gen) })
    const mine = known && (known.get(gen) ?? known.set(gen, new Map()).get(gen)!)
    async function seed(entries: AuthorEntry[]) {
      await authors.seed(entries)
      entries.forEach(([id, user]) => mine?.set(id, user))
      return new Map(entries)
    }
    return {
      async of(y: Uint8Array): Promise<Authors> {
        const clients = [...clientsOf(y).keys()].sort((one, other) => one - other)
        await authors.seed(clients.flatMap((id): AuthorEntry[] => mine?.has(id) ? [[id, mine.get(id)!]] : []))
        const entries = await authors.entries(clients)
        entries.forEach(([id, user]) => mine?.set(id, user))
        const users = [...new Set(entries.map(([, user]) => user))]
        return { users, ids: entries.map(([id, user]) => [id, users.indexOf(user)]) }
      },
      restore(owners: Authors, y: Uint8Array) {
        const { users, ids } = pruneAuthors(owners, clientsOf(y))
        return seed(ids.map(([id, at]) => [id, users[at]!]))
      },
      reserve: (ids: number[]) => seed(ids.map(id => [id, SERVER_USER])),
      again: () => authors.seed([...mine ?? []]),
    }
  }
}

export type RowAuthors = ReturnType<ReturnType<typeof rowAuthors>>
