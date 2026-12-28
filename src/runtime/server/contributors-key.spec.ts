import type * as crypto from 'node:crypto'
import { generateKeyPairSync } from 'node:crypto'
import { describe, expect, test, vi } from 'vitest'
import { contributorsKey } from './contributors-key'
import { BUNDLE_PRIVATE_KEY, BUNDLE_PUBLIC_KEY } from '../../../test/utils/contributors-keys'

const runtime = vi.hoisted(() => ({ der: false }))

vi.mock('node:crypto', async (original) => {
  const real = await original<typeof crypto>()
  const plain = (key: unknown) => runtime.der ? { key: (key as { key: crypto.KeyObject }).key } : key
  return {
    ...real,
    sign: (algorithm: string, data: Buffer, key: unknown) => real.sign(algorithm, data, plain(key) as crypto.SignKeyObjectInput),
    verify: (algorithm: string, data: Buffer, key: unknown, signature: Buffer) => real.verify(algorithm, data, plain(key) as crypto.VerifyKeyObjectInput, signature),
  }
})

const pem = (curve: string, type: 'pkcs8' | 'sec1' = 'pkcs8') => generateKeyPairSync('ec', { namedCurve: curve }).privateKey.export({ type, format: 'pem' }).toString()
const named = /NUXT_CWA_CONTRIBUTORS_KEY/

describe('the key saves are signed with to name who changed the text', () => {
  test.each([['unset', undefined], ['empty', ''], ['only spaces', '  \n ']])('%s, is no key, so nothing is signed', (_name, setting) => {
    expect(contributorsKey(setting)).toEqual({})
  })

  test.each([
    ['PKCS8 with real newlines', BUNDLE_PRIVATE_KEY],
    ['PKCS8 with \\n for its newlines, on one line', BUNDLE_PRIVATE_KEY.replaceAll('\n', '\\n')],
    ['PKCS8 with spaces and newlines around it', `\n  ${BUNDLE_PRIVATE_KEY}\n`],
    ['SEC1', pem('prime256v1', 'sec1')],
  ])('a P-256 private key in PEM is read: %s', (_name, setting) => {
    const read = contributorsKey(setting)

    expect('key' in read && [read.key!.type, read.key!.asymmetricKeyDetails?.namedCurve]).toEqual(['private', 'prime256v1'])
  })

  test.each([
    ['text that is no key', 'not a key', /isn't a private key in PEM/],
    ['the public key', BUNDLE_PUBLIC_KEY, /public key/],
    ['a key on another curve', pem('secp384r1'), /isn't a P-256 key/],
    ['an RSA key', generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(), /isn't a P-256 key/],
    ['a key in quotes', `"${BUNDLE_PRIVATE_KEY}"`, /quotes/],
  ])('%s keeps co-editing from starting, with an error naming the setting', (_name, setting, why) => {
    const read = contributorsKey(setting)

    expect('error' in read && [named.test(read.error), why.test(read.error)]).toEqual([true, true])
  })

  test('a key on a server whose signatures aren\'t 64 bytes of r and s, though they verify, keeps co-editing from starting', () => {
    runtime.der = true
    const read = contributorsKey(BUNDLE_PRIVATE_KEY)
    runtime.der = false

    expect('error' in read && named.test(read.error)).toBe(true)
  })
})
