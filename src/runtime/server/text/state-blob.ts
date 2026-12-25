// Writes a version's Yjs state, epoch, term and the draft a live version's room is edited beside as the text its row's state holds, refused past the API's 8 MB, and reads it back.
import { decodeUpdate, encodeUpdate } from './encoded-update'

export interface StateBlob { y: Uint8Array, epoch: number, term: number, beside?: string }

export const STATE_LIMIT = 8_388_608

export class StateTooLarge extends Error {
  constructor(readonly size: number) {
    super(`A shared text's state of ${size} characters is over the API's ${STATE_LIMIT}`)
  }
}

const isCount = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0

export function encodeStateBlob({ y, epoch, term, beside }: StateBlob) {
  const state = JSON.stringify({ y: encodeUpdate(y), epoch, term, ...(beside && { beside }) })
  if (state.length > STATE_LIMIT) {
    throw new StateTooLarge(state.length)
  }
  return state
}

export function decodeStateBlob(state: string | null | undefined): StateBlob | undefined {
  try {
    const { y, epoch, term, beside } = JSON.parse(state ?? '') as Record<string, unknown>
    if (typeof y !== 'string' || !isCount(epoch) || !isCount(term) || (beside !== undefined && typeof beside !== 'string')) {
      return undefined
    }
    const bytes = decodeUpdate(y)
    return encodeUpdate(bytes) === y ? { y: bytes, epoch, term, ...(beside && { beside }) } : undefined
  }
  catch {
    return undefined
  }
}
