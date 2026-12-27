// Writes a text's Yjs state with its history's generation and lineage, the owner's term and server, and the op count as the text a row's state holds, refused past the API's 8 MB, and reads it back.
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

export function encodeStateBlob({ y, gen, lineage, term, server, ops }: StateBlob) {
  const state = JSON.stringify({ y: encodeUpdate(y), gen, lineage, term, server, ops })
  if (state.length > STATE_LIMIT) {
    throw new StateTooLarge(state.length)
  }
  return state
}

export function decodeStateBlob(state: string | null | undefined): StateBlob | undefined {
  try {
    const { y, gen, lineage, term, server, ops } = JSON.parse(state ?? '') as Record<string, unknown>
    if (typeof y !== 'string' || !isCount(gen) || !isName(lineage) || !isCount(term) || !isName(server) || !isCount(ops)) {
      return undefined
    }
    const bytes = decodeUpdate(y)
    return encodeUpdate(bytes) === y ? { y: bytes, gen, lineage, term, server, ops } : undefined
  }
  catch {
    return undefined
  }
}
