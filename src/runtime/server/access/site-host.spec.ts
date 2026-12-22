import { describe, expect, test } from 'vitest'
import { siteHost, textFor } from './site-host'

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
