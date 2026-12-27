// Writes a text's Yjs state with its history's generation and lineage, the owner's term and server and the op count as the text a row's state holds, signed under the site's secret for its text and the hash of the HTML its row names, refused past the API's 8 MB, and reads back only a blob signed so for that text and hash.
import { createHmac, timingSafeEqual } from 'node:crypto'
import type { Text } from '../owner/names'
import { decodeUpdate, encodeUpdate } from './encoded-update'

export interface StateBlob { y: Uint8Array, gen: number, lineage: string, term: number, server: string, ops: number }

export const STATE_LIMIT = 8_388_608

export class StateTooLarge extends Error {
  constructor(readonly size: number) {
    super(`A shared text's state of ${size} characters is over the API's ${STATE_LIMIT}`)
  }
}

const isCount = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0
const isName = (value: unknown): value is string => typeof value === 'string' && value !== ''

export function createStateBlobs(secret: string) {
  const signatureOf = (signed: string) => createHmac('sha256', secret).update(signed).digest('base64url')

  return {
    of({ site, iri, field }: Text) {
      const signedText = ({ y, gen, lineage, term, server, ops }: Record<string, unknown>, htmlHash: string) => JSON.stringify({ site, iri, field, htmlHash, y, gen, lineage, term, server, ops })

      function signedBy(fields: Record<string, unknown>, htmlHash: string) {
        const given = Buffer.from(typeof fields.signature === 'string' ? fields.signature : '')
        const expected = Buffer.from(signatureOf(signedText(fields, htmlHash)))
        return given.length === expected.length && timingSafeEqual(given, expected)
      }

      return {
        encode({ y, gen, lineage, term, server, ops }: StateBlob, htmlHash: string) {
          const fields = { y: encodeUpdate(y), gen, lineage, term, server, ops }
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
            if (typeof y !== 'string' || !isCount(gen) || !isName(lineage) || !isCount(term) || !isName(server) || !isCount(ops)) {
              return undefined
            }
            const bytes = decodeUpdate(y)
            return encodeUpdate(bytes) === y ? { y: bytes, gen, lineage, term, server, ops } : undefined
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
