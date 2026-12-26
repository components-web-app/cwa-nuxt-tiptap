import { describe, expect, test } from 'vitest'
import { distTagFor, publishedVersions } from '../../scripts/release-dist-tag.mjs'

describe('distTagFor', () => {
  test('a stable version is published as latest', () => {
    expect(distTagFor('2.0.0', ['2.0.0-alpha.1', '2.0.0-alpha.2'])).toBe('latest')
  })

  test('a pre-release is published as latest while no stable version exists', () => {
    expect(distTagFor('2.0.0-alpha.3', ['2.0.0-alpha.1', '2.0.0-alpha.2'])).toBe('latest')
    expect(distTagFor('2.0.0-beta.1', [])).toBe('latest')
  })

  test('once a stable version exists, a pre-release goes under its own tag and leaves latest alone', () => {
    expect(distTagFor('2.1.0-alpha.1', ['2.0.0-alpha.2', '2.0.0'])).toBe('alpha')
    expect(distTagFor('3.0.0-rc.2', ['2.0.0'])).toBe('rc')
  })

  const PEER = '^2.0.0-beta.2 || >=0.0.0-0 <0.0.1'

  test('a version whose @cwa/nuxt peer no published module release satisfies is staged under next', () => {
    expect(distTagFor('0.1.0-alpha.15', ['0.1.0-alpha.11'], { range: PEER, released: ['2.0.0-alpha.67', '2.0.0-beta.1'] })).toBe('next')
  })

  test('once the module release it needs is out, it is staged under latest', () => {
    expect(distTagFor('0.1.0-alpha.15', ['0.1.0-alpha.11'], { range: PEER, released: ['2.0.0-beta.1', '2.0.0-beta.2'] })).toBe('latest')
  })
})

describe('publishedVersions', () => {
  const failing = (code: string) => () => {
    throw Object.assign(new Error('npm failed'), { stdout: JSON.stringify({ error: { code } }) })
  }

  test('lists the versions on npm, also when there is only one', () => {
    expect(publishedVersions(() => '["1.0.0","1.1.0"]')).toEqual(['1.0.0', '1.1.0'])
    expect(publishedVersions(() => '"1.0.0"')).toEqual(['1.0.0'])
  })

  test('a package not on npm yet has none, so its first release can go out', () => {
    expect(publishedVersions(failing('E404'))).toEqual([])
  })

  test('any other npm failure stops the release, rather than guessing the tag', () => {
    expect(() => publishedVersions(failing('E500'))).toThrow('npm failed')
  })
})
