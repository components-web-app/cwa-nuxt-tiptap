import { describe, expect, test } from 'vitest'
import { createGrants, GRANT_MS, newClientId, pairsIn } from './grants'
import type { GrantScope } from './grants'

const SECRET = 'a-secret-of-at-least-thirty-two-characters'
const SCOPE: GrantScope = { site: 'site.test', iri: '/_api/component/html_contents/1', field: 'html', gen: 3, user: '/_api/_/users/ann' }
const NOW = 1_800_000_000_000

const pairOf = ({ clientId, grant }: { clientId: number, grant: string }) => `${clientId}.${grant}`

describe('an editor ID the server issues', () => {
  test('is a whole number from 1 to 2^53 - 1, different each time', () => {
    const ids = Array.from({ length: 200 }, () => newClientId())

    expect([ids.every(id => Number.isSafeInteger(id) && id >= 1), new Set(ids).size, ids.some(id => id > 2 ** 32)]).toEqual([true, 200, true])
  })

  test('is never 0, drawn again when the random bits would make it so', () => {
    const draws = [Buffer.alloc(8), Buffer.from([0, 0, 0, 0, 0, 0, 0x08, 0])]

    expect(newClientId(() => draws.shift()!)).toBe(1)
  })

  test('verifies for the site, published IRI, field, gen and user it was issued for, as its whole 53 bits', () => {
    const grants = createGrants(SECRET)
    const issued = grants.issue(SCOPE, NOW, Number.MAX_SAFE_INTEGER)

    expect([...grants.verified(pairsIn(pairOf(issued))!, SCOPE, NOW)]).toEqual([Number.MAX_SAFE_INTEGER])
  })

  test('verifies until a week after it was issued, and not after', () => {
    const grants = createGrants(SECRET)
    const pair = pairOf(grants.issue(SCOPE, NOW, 7))

    expect([grants.verified(pairsIn(pair)!, SCOPE, NOW + GRANT_MS).size, grants.verified(pairsIn(pair)!, SCOPE, NOW + GRANT_MS + 1).size, GRANT_MS]).toEqual([1, 0, 7 * 24 * 3_600_000])
  })

  test.each([
    ['another site', { site: 'other.test' }],
    ['another published IRI', { iri: '/_api/component/html_contents/2' }],
    ['another field', { field: 'title' }],
    ['another gen', { gen: 4 }],
    ['another user', { user: '/_api/_/users/ben' }],
  ])('names no editor ID for %s', (_, other) => {
    const grants = createGrants(SECRET)
    const pair = pairOf(grants.issue(SCOPE, NOW, 7))

    expect([grants.verified(pairsIn(pair)!, { ...SCOPE, ...other }, NOW).size, grants.verified(pairsIn(pair)!, SCOPE, NOW).size]).toEqual([0, 1])
  })

  test.each([
    ['signed under another secret', () => pairOf(createGrants(`${SECRET}-other`).issue(SCOPE, NOW, 7))],
    ['with another editor ID', (pair: string) => pair.replace(/^7\./, '8.')],
    ['with another time of issue', (pair: string) => pair.replace(`.${NOW}.`, `.${NOW + 1}.`)],
    ['with a changed signature', (pair: string) => pair.replace(/.$/, last => last === 'A' ? 'B' : 'A')],
  ])('names no editor ID when %s', (_, change) => {
    const grants = createGrants(SECRET)
    const pair = pairOf(grants.issue(SCOPE, NOW, 7))

    expect([change(pair) !== pair, grants.verified(pairsIn(change(pair))!, SCOPE, NOW).size]).toEqual([true, 0])
  })

  test('of several, only those that verify are named', () => {
    const grants = createGrants(SECRET)
    const mine = grants.issue(SCOPE, NOW, 7)
    const theirs = grants.issue({ ...SCOPE, user: '/_api/_/users/ben' }, NOW, 8)
    const older = grants.issue(SCOPE, NOW - GRANT_MS - 1, 9)

    expect([...grants.verified(pairsIn([mine, theirs, older].map(pairOf).join(','))!, SCOPE, NOW)]).toEqual([7])
  })
})

describe('a join\'s token of editor IDs and their grants', () => {
  const pair = (id: number | string) => `${id}.${NOW}.${'A'.repeat(43)}`

  test('of none is read as none', () => {
    expect(pairsIn('')).toEqual([])
  })

  test('of 64 pairs, the most one join may name, is read whole', () => {
    const token = Array.from({ length: 64 }, (_, at) => pair(at + 1)).join(',')

    expect(pairsIn(token)?.length).toBe(64)
  })

  test.each([
    ['of words', 'abc'],
    ['of an editor ID alone', '7'],
    ['ending in a comma', `${pair(7)},`],
    ['with an empty pair', `${pair(7)},,${pair(8)}`],
    ['with a negative ID', pair(-1)],
    ['with an ID of 0', pair(0)],
    ['with an ID past 2^53 - 1', pair(2 ** 53)],
    ['with a short signature', `7.${NOW}.${'A'.repeat(42)}`],
    ['of 65 pairs', Array.from({ length: 65 }, (_, at) => pair(at + 1)).join(',')],
  ])('%s is not read', (_, token) => {
    expect(pairsIn(token)).toBeUndefined()
  })
})
