// Reads a version's row from the API's collaboration state, its IRI, version, forVersion and hash beside the blob it holds, or none for a row of no state, of an earlier form or not signed under the site's secret, which is read only as where it is and the generation it names.
import type { StateBlob, StateBlobs } from './state-blob'

export interface Row extends StateBlob {
  iri: string
  version: number
  forVersion: number | null
  htmlHash: string
  state: string
}

export interface Unread { iri: string, version: number, gen: number }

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

function namedGen(state: unknown) {
  try {
    const { gen } = JSON.parse(typeof state === 'string' ? state : '') as Record<string, unknown>
    return isCount(gen) && gen < Number.MAX_SAFE_INTEGER ? gen : 0
  }
  catch {
    return 0
  }
}

export function readUnread(item: unknown): Unread | undefined {
  const { '@id': iri, state, _metadata } = (item ?? {}) as Record<string, any>
  const version = _metadata?.version
  return typeof iri === 'string' && isCount(version) ? { iri, version, gen: namedGen(state) } : undefined
}
