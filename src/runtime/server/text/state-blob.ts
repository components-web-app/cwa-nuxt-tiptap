// Writes a version's Yjs state, epoch and term as the text its row's state holds, refused past the API's 8 MB, and reads it back.
import { decodeUpdate, encodeUpdate } from './encoded-update'

export interface StateBlob { y: Uint8Array, epoch: number, term: number }

export const STATE_LIMIT = 8_388_608

export class StateTooLarge extends Error {
  constructor(readonly size: number) {
    super(`A shared text's state of ${size} characters is over the API's ${STATE_LIMIT}`)
  }
}

const isCount = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0

export function encodeStateBlob({ y, epoch, term }: StateBlob) {
  const state = JSON.stringify({ y: encodeUpdate(y), epoch, term })
  if (state.length > STATE_LIMIT) {
    throw new StateTooLarge(state.length)
  }
  return state
}

export function decodeStateBlob(state: string | null | undefined): StateBlob | undefined {
  try {
    const { y, epoch, term } = JSON.parse(state ?? '') as Record<string, unknown>
    if (typeof y !== 'string' || !isCount(epoch) || !isCount(term)) {
      return undefined
    }
    const bytes = decodeUpdate(y)
    return encodeUpdate(bytes) === y ? { y: bytes, epoch, term } : undefined
  }
  catch {
    return undefined
  }
}
