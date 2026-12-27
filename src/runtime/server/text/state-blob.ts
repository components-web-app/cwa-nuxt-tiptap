// Writes a text's Yjs state with its history's generation and lineage, the owner's term and server, the op count and the users its editor IDs belong to as the text a row's state holds, signed under the site's secret for its text and the hash of the HTML its row names, refused past the API's 8 MB, and reads back only a blob signed so for that text and hash.
import { createHmac, timingSafeEqual } from 'node:crypto'
import type { Text } from '../owner/names'
import { decodeUpdate, encodeUpdate } from './encoded-update'

export interface Authors { users: string[], ids: [number, number][] }

export interface StateBlob { y: Uint8Array, gen: number, lineage: string, term: number, server: string, ops: number, authors: Authors }

export const STATE_LIMIT = 8_388_608

export const noAuthors = (): Authors => ({ users: [], ids: [] })

export class StateTooLarge extends Error {
  constructor(readonly size: number) {
    super(`A shared text's state of ${size} characters is over the API's ${STATE_LIMIT}`)
  }
}

const isCount = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0
const isName = (value: unknown): value is string => typeof value === 'string' && value !== ''
const isClient = (value: unknown): value is number => isCount(value) && value <= 0xFFFF_FFFF

function readAuthors(value: unknown): Authors | undefined {
  const { users, ids } = (value ?? {}) as Record<string, unknown>
  if (!Array.isArray(users) || !users.every(isName) || new Set(users).size !== users.length || !Array.isArray(ids)) {
    return undefined
  }
  const clients = new Set<number>()
  for (const id of ids) {
    if (!Array.isArray(id) || id.length !== 2 || !isClient(id[0]) || !isCount(id[1]) || id[1] >= users.length || clients.has(id[0])) {
      return undefined
    }
    clients.add(id[0])
  }
  return { users, ids: ids as [number, number][] }
}

export function pruneAuthors({ users, ids }: Authors, stateVector: Map<number, number>): Authors {
  const kept = ids.filter(([client]) => stateVector.has(client))
  const named = users.flatMap((user, at) => kept.some(([, index]) => index === at) ? [at] : [])
  return { users: named.map(at => users[at]!), ids: kept.map(([client, index]) => [client, named.indexOf(index)]) }
}

export function createStateBlobs(secret: string) {
  const signatureOf = (signed: string) => createHmac('sha256', secret).update(signed).digest('base64url')

  return {
    of({ site, iri, field }: Text) {
      const signedText = ({ y, gen, lineage, term, server, ops, authors }: Record<string, unknown>, htmlHash: string) => JSON.stringify({ site, iri, field, htmlHash, y, gen, lineage, term, server, ops, authors })

      function signedBy(fields: Record<string, unknown>, htmlHash: string) {
        const given = Buffer.from(typeof fields.signature === 'string' ? fields.signature : '')
        const expected = Buffer.from(signatureOf(signedText(fields, htmlHash)))
        return given.length === expected.length && timingSafeEqual(given, expected)
      }

      return {
        encode({ y, gen, lineage, term, server, ops, authors }: StateBlob, htmlHash: string) {
          const fields = { y: encodeUpdate(y), gen, lineage, term, server, ops, authors }
          const state = JSON.stringify({ ...fields, signature: signatureOf(signedText(fields, htmlHash)) })
          if (state.length > STATE_LIMIT) {
            throw new StateTooLarge(state.length)
          }
          return state
        },
        decode(state: string | null | undefined, htmlHash: string): StateBlob | undefined {
          try {
            const fields = JSON.parse(state ?? '') as Record<string, unknown>
            if (!signedBy(fields, htmlHash)) {
              return undefined
            }
            const { y, gen, lineage, term, server, ops } = fields
            const authors = readAuthors(fields.authors)
            if (typeof y !== 'string' || !isCount(gen) || !isName(lineage) || !isCount(term) || !isName(server) || !isCount(ops) || !authors) {
              return undefined
            }
            const bytes = decodeUpdate(y)
            return encodeUpdate(bytes) === y ? { y: bytes, gen, lineage, term, server, ops, authors } : undefined
          }
          catch {
            return undefined
          }
        },
      }
    },
  }
}

export type StateBlobs = ReturnType<typeof createStateBlobs>

export type TextBlobs = ReturnType<StateBlobs['of']>
