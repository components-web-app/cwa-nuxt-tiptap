// Writes a text's Yjs state with its history's generation and lineage, the owner's term and server, the op count and the last Deletes run on it, with the state each one's save held, what its edit removed and whether it was undone, as the text a row's state holds, signed under the site's secret for its text and the hash of the HTML its row names, once over all but the Deletes, as servers from before they were kept read it, and once more with them, refused past the API's 8 MB, and reads back only a blob signed so for that text and hash.
import { createHmac, timingSafeEqual } from 'node:crypto'
import type { DeletedAt } from '../../co-editing/protocol'
import type { Text } from '../owner/names'
import { decodeUpdate, encodeUpdate } from './encoded-update'

export interface StateBlob { y: Uint8Array, gen: number, lineage: string, term: number, server: string, ops: number, deletes?: DeletedAt[] }

export const STATE_LIMIT = 8_388_608

export class StateTooLarge extends Error {
  constructor(readonly size: number) {
    super(`A shared text's state of ${size} characters is over the API's ${STATE_LIMIT}`)
  }
}

const isCount = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0
const isName = (value: unknown): value is string => typeof value === 'string' && value !== ''
const isBase64 = (value: unknown): value is string => typeof value === 'string' && encodeUpdate(decodeUpdate(value)) === value
const isDelete = (value: unknown) => {
  const { ops, opId, notice, saved, removed, undone } = (value ?? {}) as Record<string, unknown>
  return isCount(ops) && isName(opId) && (notice === undefined || typeof notice === 'string') && [saved, removed].every(bytes => bytes === undefined || isBase64(bytes)) && (undone === undefined || undone === true)
}
const readDelete = ({ saved, removed, ...rest }: Record<string, unknown>) => ({ ...rest, ...(typeof saved === 'string' && { saved: decodeUpdate(saved) }), ...(typeof removed === 'string' && { removed: decodeUpdate(removed) }) }) as DeletedAt
const writeDelete = ({ saved, removed, ...rest }: DeletedAt) => ({ ...rest, ...(saved && { saved: encodeUpdate(saved) }), ...(removed && { removed: encodeUpdate(removed) }) })
const deletesIn = (value: unknown) => value === undefined ? [] : Array.isArray(value) && value.every(isDelete) ? value.map(readDelete) : undefined

export function createStateBlobs(secret: string) {
  const signatureOf = (signed: string) => createHmac('sha256', secret).update(signed).digest('base64url')

  return {
    of({ site, iri, field }: Text) {
      const signedText = ({ y, gen, lineage, term, server, ops }: Record<string, unknown>, htmlHash: string) => JSON.stringify({ site, iri, field, htmlHash, y, gen, lineage, term, server, ops })
      const deletesText = ({ y, gen, lineage, term, server, ops, deletes }: Record<string, unknown>, htmlHash: string) => JSON.stringify({ site, iri, field, htmlHash, y, gen, lineage, term, server, ops, deletes })

      function matches(signature: unknown, text: string) {
        const given = Buffer.from(typeof signature === 'string' ? signature : '')
        const expected = Buffer.from(signatureOf(text))
        return given.length === expected.length && timingSafeEqual(given, expected)
      }

      function signedBy(fields: Record<string, unknown>, htmlHash: string) {
        return matches(fields.signature, signedText(fields, htmlHash)) && (fields.deletes === undefined || matches(fields.deletesSignature, deletesText(fields, htmlHash)))
      }

      return {
        encode({ y, gen, lineage, term, server, ops, deletes }: StateBlob, htmlHash: string) {
          const fields = { y: encodeUpdate(y), gen, lineage, term, server, ops, ...(deletes?.length && { deletes: deletes.map(writeDelete) }) }
          const state = JSON.stringify({ ...fields, signature: signatureOf(signedText(fields, htmlHash)), ...(fields.deletes && { deletesSignature: signatureOf(deletesText(fields, htmlHash)) }) })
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
            const deletes = deletesIn(fields.deletes)
            if (typeof y !== 'string' || !isCount(gen) || !isName(lineage) || !isCount(term) || !isName(server) || !isCount(ops) || !deletes) {
              return undefined
            }
            const bytes = decodeUpdate(y)
            return encodeUpdate(bytes) === y ? { y: bytes, gen, lineage, term, server, ops, ...(deletes.length > 0 && { deletes }) } : undefined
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
