import { describe, expect, test } from 'vitest'
import { visitorAddress } from './visitor-address'

const request = (headers: Record<string, string>) => new Request('http://site.test/_cwa/collaboration', { headers })

describe('the address a connection is counted under', () => {
  test.each([
    ['the one address the proxy sets', { 'x-forwarded-for': '198.51.100.7' }, '198.51.100.7'],
    ['the address the proxy added after a chain sent by the client', { 'x-forwarded-for': '203.0.113.9, 10.0.0.1, 198.51.100.7' }, '198.51.100.7'],
    ['the proxy\'s chain even when a real-ip header is also sent', { 'x-forwarded-for': '198.51.100.7', 'x-real-ip': '203.0.113.9' }, '198.51.100.7'],
    ['the real-ip header when there is no chain', { 'x-real-ip': '198.51.100.8' }, '198.51.100.8'],
    ['the socket\'s own address when neither is sent', {}, '192.0.2.4'],
  ])('is %s', (_, headers, address) => {
    expect(visitorAddress(request(headers), '192.0.2.4')).toBe(address)
  })

  test('is one shared address when there is neither a header nor a socket address', () => {
    expect(visitorAddress(request({}), undefined)).toBe('')
  })
})
