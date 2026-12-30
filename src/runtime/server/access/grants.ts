// Issues the editor IDs a window may write a text under, from 2^52 up so the server's copy that puts held keys in can sort below them, each with a grant signed for the site, published IRI, field, gen and user and good for a week, and reads a join's token as the pairs it names and the IDs among them whose grant verifies.
import { createHmac, timingSafeEqual, webcrypto } from 'node:crypto'
import { MAX_EDITOR_IDS, PAIR } from '../../co-editing/shared-text'
import type { Issued } from '../../co-editing/shared-text'

export const GRANT_MS = 7 * 24 * 3_600_000

export interface GrantScope { site: string, iri: string, field: string, gen: number, user: string }

export interface Pair { clientId: number, issuedAt: number, signature: string }

const isClientId = (id: number) => Number.isSafeInteger(id) && id >= 1

export const ISSUED_FROM = 2 ** 52

export function newClientId(bytes = () => webcrypto.getRandomValues(new Uint8Array(8))) {
  const drawn = bytes()
  return Number((new DataView(drawn.buffer, drawn.byteOffset, 8).getBigUint64(0) >> 12n) | BigInt(ISSUED_FROM))
}

export function pairsIn(token: string): Pair[] | undefined {
  const pairs = (token ? token.split(',') : []).map((pair) => {
    const [, id, at, signature] = PAIR.exec(pair) ?? []
    return { clientId: Number(id), issuedAt: Number(at), signature: signature! }
  })
  return pairs.length <= MAX_EDITOR_IDS && pairs.every(({ clientId }) => isClientId(clientId)) ? pairs : undefined
}

export function createGrants(secret: string) {
  const signatureOf = ({ site, iri, field, gen, user }: GrantScope, clientId: number, issuedAt: number) => createHmac('sha256', secret).update(JSON.stringify(['cwa:grant:v1', site, iri, field, gen, user, clientId, issuedAt])).digest('base64url')

  function verifies({ clientId, issuedAt, signature }: Pair, scope: GrantScope, now: number) {
    if (now - issuedAt > GRANT_MS) {
      return false
    }
    return timingSafeEqual(Buffer.from(signature), Buffer.from(signatureOf(scope, clientId, issuedAt)))
  }

  return {
    issue(scope: GrantScope, issuedAt: number, clientId: number): Issued {
      return { clientId, grant: `${issuedAt}.${signatureOf(scope, clientId, issuedAt)}` }
    },
    verified: (pairs: Pair[], scope: GrantScope, now: number) => new Set(pairs.filter(pair => verifies(pair, scope, now)).map(({ clientId }) => clientId)),
  }
}

export type Grants = ReturnType<typeof createGrants>
