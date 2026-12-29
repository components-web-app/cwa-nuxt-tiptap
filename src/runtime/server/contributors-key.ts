// Reads NUXT_CWA_CONTRIBUTORS_KEY, the ECDSA P-256 private key that saves are signed with to tell the API who changed the text: none when it is unset, and a reason co-editing can't start when it is set but can't sign.
import { createPrivateKey, createPublicKey, sign, verify } from 'node:crypto'
import type { KeyObject } from 'node:crypto'

const SIGNATURE_BYTES = 64
const HOW = 'Set it to an ECDSA P-256 private key in PEM, made with `openssl genpkey -algorithm EC -pkeyopt ec_paramgen_curve:P-256`, the same on every server of the site, or leave it unset to save without naming who changed the text.'

const refused = (why: string) => ({ error: `Co-editing is off: NUXT_CWA_CONTRIBUTORS_KEY ${why}. ${HOW}` })

function signs(key: KeyObject) {
  const input = Buffer.alloc(32, 1)
  const signature = sign('sha256', input, { key, dsaEncoding: 'ieee-p1363' })
  return signature.length === SIGNATURE_BYTES && verify('sha256', input, { key: createPublicKey(key), dsaEncoding: 'ieee-p1363' }, signature)
}

export function contributorsKey(setting: unknown): { key?: KeyObject } | { error: string } {
  const text = typeof setting === 'string' ? setting.replaceAll('\\n', '\n').trim() : ''
  if (!text) {
    return {}
  }
  if (/^["']/.test(text)) {
    return refused('is in quotes; set the PEM without them')
  }
  if (text.includes('PUBLIC KEY')) {
    return refused('is a public key; the API holds that one, and this server needs its private key')
  }
  let key: KeyObject
  try {
    key = createPrivateKey(text)
  }
  catch {
    return refused('isn\'t a private key in PEM')
  }
  if (key.asymmetricKeyType !== 'ec' || key.asymmetricKeyDetails?.namedCurve !== 'prime256v1') {
    return refused('isn\'t a P-256 key')
  }
  return signs(key) ? { key } : refused('can\'t sign as ES256 on this server')
}
