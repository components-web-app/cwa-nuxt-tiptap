import { describe, expect, test } from 'vitest'
import { edgeOf } from '../../scripts/edge-version.mjs'

const pkg = { name: '@cwa/nuxt-tiptap', version: '0.1.0-alpha.17', peerDependencies: { '@cwa/nuxt': '^2.0.0-beta.2 || >=0.0.0-0 <0.0.1' } }

describe('edgeOf', () => {
  test('names the edge package and gives it a version from the minute and the commit', () => {
    expect(edgeOf(pkg, 'abc1234', 29973001)).toMatchObject({ name: '@cwa/nuxt-tiptap-edge', version: '0.0.0-29973001.abc1234' })
  })

  test('keeps every other field as it was', () => {
    expect(edgeOf(pkg, 'abc1234', 29973001).peerDependencies).toEqual(pkg.peerDependencies)
  })

  test('a later minute gives a version npm orders after the earlier one', () => {
    const versions = [edgeOf(pkg, 'fff0000', 29973001).version, edgeOf(pkg, 'aaa0000', 29973002).version]
    expect([...versions].sort((one, other) => one.localeCompare(other, 'en', { numeric: true }))).toEqual(versions)
  })

  test('refuses a commit that is not a short hash, so a version is never made from nothing', () => {
    expect(() => edgeOf(pkg, '', 29973001)).toThrow('commit')
  })
})
