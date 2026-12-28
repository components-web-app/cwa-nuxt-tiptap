import { createHash, createPrivateKey } from 'node:crypto'
import { describe, expect, test } from 'vitest'
import { signContributors } from './contributors-header'
import { BUNDLE_PRIVATE_KEY, BUNDLE_VECTOR, readSigned } from '../../../../test/utils/contributors-keys'

const key = createPrivateKey(BUNDLE_PRIVATE_KEY)
const claim = { htu: '/_api/component/html_contents/1', body: '{"html":"<p>Ann and Bob</p>"}', ifMatch: '"3"', sub: '/_api/users/ann', contributors: ['/_api/users/ann', '/_api/users/bob'] }

describe('the signed header naming who changed a text', () => {
  test('signs the method, the path, a hash of the exact body sent, If-Match, the user sending it and the contributors, and verifies with the public key as r and s of 32 bytes each', () => {
    const read = readSigned(signContributors(key, claim, 1_798_761_600_000))

    expect([read.verifies, read.signature.length, read.claims]).toEqual([true, 64, {
      htm: 'PATCH',
      htu: claim.htu,
      body_sha256: createHash('sha256').update(claim.body, 'utf8').digest('hex'),
      if_match: '"3"',
      sub: '/_api/users/ann',
      contributors: ['/_api/users/ann', '/_api/users/bob'],
      iat: 1_798_761_600,
      exp: 1_798_761_720,
    }])
  })

  test('hashes the body as the UTF-8 bytes of the string sent, byte for byte', () => {
    const body = JSON.stringify({ html: '<p>Café ☕ 𝄞</p>' })

    expect(readSigned(signContributors(key, { ...claim, body }, 0)).claims.body_sha256).toBe(createHash('sha256').update(Buffer.from(body, 'utf8')).digest('hex'))
  })

  test('gives iat and exp in whole seconds, exp 120 s after iat', () => {
    const { iat, exp } = readSigned(signContributors(key, claim, 1_798_761_600_999)).claims

    expect([iat, exp]).toEqual([1_798_761_600, 1_798_761_720])
  })

  test('has exactly {"alg":"ES256"} as its protected header', () => {
    expect(readSigned(signContributors(key, claim, 0)).header).toBe('{"alg":"ES256"}')
  })

  test('is read as the bundle reads its own test vector: the same encoding verifies, and the same body gives the same hash', () => {
    const vector = readSigned(BUNDLE_VECTOR.jws)
    const ours = readSigned(signContributors(key, { htu: vector.claims.htu, body: BUNDLE_VECTOR.body, ifMatch: vector.claims.if_match, sub: vector.claims.sub, contributors: vector.claims.contributors }, vector.claims.iat * 1000))
    const shared = ({ iat: _iat, exp: _exp, ...rest }: Record<string, unknown>) => rest

    expect([vector.verifies, ours.verifies, shared(ours.claims)]).toEqual([true, true, shared(vector.claims)])
  })
})
