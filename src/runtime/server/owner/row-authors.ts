// Carries who owns each editor ID of a text's history between Redis and its rows, for one generation: a state's owners as its row names them, a row's owners put back, and the IDs the servers write with kept for the servers.
import * as Y from 'yjs'
import { createAuthors, SERVER_USER } from '../access/authors'
import { pruneAuthors } from '../text/state-blob'
import type { Authors } from '../text/state-blob'
import { namesOf } from './names'
import type { Text } from './names'
import type { Redis } from './ports'

export const clientsOf = (y: Uint8Array) => Y.decodeStateVector(Y.encodeStateVectorFromUpdate(y))

export const newIn = (doc: Y.Doc, update: Uint8Array) => [...clientsOf(update).keys()].filter(client => Y.getState(doc.store, client) === 0)

export function rowAuthors({ redis, text }: { redis: Pick<Redis, 'hsetnx' | 'hset' | 'hget' | 'hmget' | 'pexpire'>, text: Text }) {
  return (gen: number) => {
    const authors = createAuthors({ redis, key: namesOf(text).authors(gen) })
    return {
      async of(y: Uint8Array): Promise<Authors> {
        const entries = await authors.entries([...clientsOf(y).keys()].sort((one, other) => one - other))
        const users = [...new Set(entries.map(([, user]) => user))]
        return { users, ids: entries.map(([id, user]) => [id, users.indexOf(user)]) }
      },
      restore(owners: Authors, y: Uint8Array) {
        const { users, ids } = pruneAuthors(owners, clientsOf(y))
        return authors.seed(ids.map(([id, at]) => [id, users[at]!]))
      },
      reserve: (ids: number[]) => authors.seed(ids.map(id => [id, SERVER_USER])),
    }
  }
}

export type RowAuthors = ReturnType<ReturnType<typeof rowAuthors>>
