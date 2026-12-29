// Signs the header that tells the API who changed a text in one write: ES256 over the method, the path, a hash of the exact body sent, If-Match, the user sending it and the people named, at most 50, for 120 s.
import { createHash, sign } from 'node:crypto'
import type { KeyObject } from 'node:crypto'

export const CONTRIBUTORS_HEADER = 'x-cwa-contributors'
const LIFETIME_S = 120
export const MOST_CONTRIBUTORS = 50
const PROTECTED = Buffer.from('{"alg":"ES256"}').toString('base64url')

export interface ContributorsClaim { htu: string, body: string, ifMatch: string, sub: string, contributors: string[] }

export function signContributors(key: KeyObject, { htu, body, ifMatch, sub, contributors }: ContributorsClaim, now: number) {
  const iat = Math.floor(now / 1000)
  const claims = { htm: 'PATCH', htu, body_sha256: createHash('sha256').update(body, 'utf8').digest('hex'), if_match: ifMatch, sub, contributors, iat, exp: iat + LIFETIME_S }
  const input = `${PROTECTED}.${Buffer.from(JSON.stringify(claims)).toString('base64url')}`
  return `${input}.${sign('sha256', Buffer.from(input), { key, dsaEncoding: 'ieee-p1363' }).toString('base64url')}`
}
