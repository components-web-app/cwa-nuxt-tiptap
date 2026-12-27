// Reads a version's row from the API's collaboration state, its IRI, version, forVersion and hash beside the blob it holds, or none for a row of no state or of an earlier form.
import type { StateBlob, StateBlobs } from './state-blob'

export interface Row extends StateBlob {
  iri: string
  version: number
  forVersion: number | null
  htmlHash: string
  state: string
}

const isCount = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0

export function readRow(item: unknown, blobs: Pick<StateBlobs, 'decode'>): Row | undefined {
  const { '@id': iri, state, htmlHash, forVersion, _metadata } = (item ?? {}) as Record<string, any>
  const blob = typeof state === 'string' ? blobs.decode(state) : undefined
  const version = _metadata?.version
  if (!blob || typeof iri !== 'string' || !isCount(version) || typeof htmlHash !== 'string') {
    return undefined
  }
  return { iri, version, forVersion: isCount(forVersion) ? forVersion : null, htmlHash, state, ...blob }
}
