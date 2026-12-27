import { describe, expect, test } from 'vitest'
import { sameSite, siteHost, textFor } from './site-host'

const headers = (values: Record<string, string>) => new Headers(values)

describe('the site a connection reached', () => {
  test.each([
    ['the host the proxy names', { 'host': 'pwa:3000', 'x-forwarded-host': 'site.test' }, 'site.test'],
    ['the request\'s own host without a proxy', { host: 'site.test:3000' }, 'site.test:3000'],
    ['the same whatever its case', { host: 'Site.TEST' }, 'site.test'],
    ['nothing when neither is sent', {}, undefined],
  ])('is %s', (_, values, host) => {
    expect(siteHost(headers(values))).toBe(host)
  })

  test('a text named for the site the connection reached is the one it may open', () => {
    expect(textFor('site.test/_api/component/html_contents/1#html', headers({ host: 'site.test' }))).toEqual({ host: 'site.test', iri: '/_api/component/html_contents/1', field: 'html' })
  })

  test.each([
    ['another site\'s text', 'other.test/_api/component/html_contents/1#html', { host: 'site.test' }],
    ['a text for the proxy\'s inner host', 'pwa:3000/_api/component/html_contents/1#html', { 'host': 'pwa:3000', 'x-forwarded-host': 'site.test' }],
    ['a name that is no text', 'site.test/nothing', { host: 'site.test' }],
    ['any text, with no host to compare', 'site.test/_api/component/html_contents/1#html', {}],
  ])('%s is refused', (_, name, values) => {
    expect(textFor(name, headers(values))).toBeUndefined()
  })
})

describe('a browser request from the site\'s own pages', () => {
  test.each([
    ['by an origin on the host the proxy names', { 'origin': 'https://site.test', 'x-forwarded-host': 'site.test' }],
  ])('is known %s', (_, values) => {
    expect(sameSite(headers(values))).toBe(true)
  })

  test.each([
    ['an origin on another host', { 'origin': 'https://other.test', 'x-forwarded-host': 'site.test' }],
    ['an origin that is no address', { 'origin': 'null', 'x-forwarded-host': 'site.test' }],
    ['the browser\'s same-origin mark and no origin', { 'sec-fetch-site': 'same-origin', 'x-forwarded-host': 'site.test' }],
    ['the browser\'s same-site mark and no origin', { 'sec-fetch-site': 'same-site', 'x-forwarded-host': 'site.test' }],
    ['neither an origin nor a mark', { 'x-forwarded-host': 'site.test' }],
  ])('is not one with %s', (_, values) => {
    expect(sameSite(headers(values))).toBe(false)
  })
})
