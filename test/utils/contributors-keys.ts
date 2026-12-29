// The API bundle's own test key pair and signed vector for the contributors claim, the reading of a signed header back into its parts, and the bundle's checks of one against the request it came on.
import { createHash, createPublicKey, verify } from 'node:crypto'

export const BUNDLE_PRIVATE_KEY = `-----BEGIN PRIVATE KEY-----
MIGHAgEAMBMGByqGSM49AgEGCCqGSM49AwEHBG0wawIBAQQg1+yEY4eW/eAebwSU
jyRAS+ihhT56Wemkqe7FeK72D6+hRANCAAQafuje8VGp3rFgNLCwqaJui7LOzqIg
nndOyP2ts5jCv0CpsoAfwq8zuPtHqvefuCr1iuH9EcH/YMa9Eu/5Mbae
-----END PRIVATE KEY-----`

export const BUNDLE_PUBLIC_KEY = `-----BEGIN PUBLIC KEY-----
MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEGn7o3vFRqd6xYDSwsKmibouyzs6i
IJ53Tsj9rbOYwr9AqbKAH8KvM7j7R6r3n7gq9Yrh/RHB/2DGvRLv+TG2ng==
-----END PUBLIC KEY-----`

export const BUNDLE_VECTOR = {
  jws: 'eyJ0eXAiOiJKV1QiLCJhbGciOiJFUzI1NiJ9.eyJpYXQiOjE3OTg3NjE2MDAsImV4cCI6MTc5ODc2MTY2MCwic3ViIjoiL19hcGkvdXNlcnMvMDE5NWYzYTItMDAwMC03MDAwLTgwMDAtMDAwMDAwMDAwMDAxIiwiaHRtIjoiUEFUQ0giLCJodHUiOiIvX2FwaS9jb21wb25lbnQvZHVtbXlfaHRtbF9jb250ZW50cy8wMTk1ZjNhMi03YzFlLTdiNGEtOWQyZS0zZjZhOGIxYzRkNWUiLCJib2R5X3NoYTI1NiI6Ijc2YjdiNWRjZGExZmUyNjRlZTM1NjY5Y2I5MzcxY2VjMWY3ZWNkMjAzODNiNjMwNWM4MDUwNGFmYWQxMmIyOGEiLCJpZl9tYXRjaCI6IlwiM1wiIiwiY29udHJpYnV0b3JzIjpbIi9fYXBpL3VzZXJzLzAxOTVmM2EyLTAwMDAtNzAwMC04MDAwLTAwMDAwMDAwMDAwMiIsIi9fYXBpL3VzZXJzLzAxOTVmM2EyLTAwMDAtNzAwMC04MDAwLTAwMDAwMDAwMDAwMyJdfQ.IY4H0xrXnOW_GZ_c7OE4RjITS_gZQ5C4iZXiv1Dh9LMaHKJoYGJuU8S8EsJc1Zi10XRcm1pspEFxFLdzjjy60Q',
  body: '{"html":"<p>Typed together</p>"}',
}

export function readSigned(header: string, publicKey = BUNDLE_PUBLIC_KEY) {
  const [protectedHeader = '', payload = '', signature = ''] = header.split('.')
  const bytes = Buffer.from(signature, 'base64url')
  return {
    header: Buffer.from(protectedHeader, 'base64url').toString(),
    claims: JSON.parse(Buffer.from(payload, 'base64url').toString()) as Record<string, any>,
    signature: bytes,
    verifies: verify('sha256', Buffer.from(`${protectedHeader}.${payload}`), { key: createPublicKey(publicKey), dsaEncoding: 'ieee-p1363' }, bytes),
  }
}

export interface SentWrite { method: string, path: string, body: unknown, ifMatch?: string, user?: string | null }

export function checkContributors(header: string, sent: SentWrite) {
  try {
    const { header: protectedHeader, claims, verifies } = readSigned(header)
    const { alg } = JSON.parse(protectedHeader) as { alg?: string }
    const contributors = claims.contributors as unknown
    const ok = verifies && alg === 'ES256' && typeof sent.body === 'string'
      && claims.htm === sent.method && claims.htu === sent.path && claims.if_match === sent.ifMatch && claims.sub === sent.user
      && claims.body_sha256 === createHash('sha256').update(sent.body, 'utf8').digest('hex')
      && Array.isArray(contributors) && contributors.length >= 1 && contributors.length <= 50 && new Set(contributors).size === contributors.length && contributors.every(user => typeof user === 'string')
      && Number.isInteger(claims.iat) && Number.isInteger(claims.exp) && claims.exp - claims.iat <= 300
    return ok ? { sub: claims.sub as string, contributors: contributors as string[] } : undefined
  }
  catch {
    return undefined
  }
}
