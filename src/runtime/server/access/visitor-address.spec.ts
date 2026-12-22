import { describe, expect, test } from 'vitest'
import { Throttle } from '@hocuspocus/extension-throttle'
import { visitorAddress } from './visitor-address'

const request = (headers: Record<string, string>) => ({ request: new Request('http://site.test/_cwa/collaboration', { headers }) })

describe('the address a connection is counted under', () => {
  test.each([
    ['the one address the proxy sets', { 'x-forwarded-for': '198.51.100.7' }, '198.51.100.7'],
    ['the address the proxy added after a chain sent by the client', { 'x-forwarded-for': '203.0.113.9, 10.0.0.1, 198.51.100.7' }, '198.51.100.7'],
    ['the proxy\'s chain even when a real-ip header is also sent', { 'x-forwarded-for': '198.51.100.7', 'x-real-ip': '203.0.113.9' }, '198.51.100.7'],
    ['the real-ip header when there is no chain', { 'x-real-ip': '198.51.100.8' }, '198.51.100.8'],
    ['nothing when neither is sent', {}, undefined],
  ])('is %s', (_, headers, address) => {
    expect(visitorAddress(request(headers))).toBe(address)
  })

  async function connect(throttle: Throttle, forwarded: string) {
    return throttle.onConnect(request({ 'x-forwarded-for': forwarded }) as never).then(() => 'in', () => 'refused')
  }

  test('a forged start to the chain neither gets round the limit nor gets another address refused', async () => {
    const throttle = new Throttle({ throttle: 3, consideredSeconds: 60, banTime: 1, getIp: visitorAddress })
    const forged = []
    for (let tries = 0; tries < 5; tries++) {
      forged.push(await connect(throttle, `203.0.113.${tries}, 198.51.100.7`))
    }
    const victim = await connect(throttle, '203.0.113.1')
    throttle.onDestroy()

    expect([forged, victim]).toEqual([['in', 'in', 'in', 'refused', 'refused'], 'in'])
  })
})
