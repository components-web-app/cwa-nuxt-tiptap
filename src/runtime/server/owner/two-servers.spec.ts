import { describe, expect, test } from 'vitest'
import { twoServers } from './two-servers'

describe('a text written by another server while this one has no Redis', () => {
  test('is reported once, naming the setting that links the servers', () => {
    const logged: string[] = []
    const check = twoServers({ lone: true, server: 'server-a', warn: message => logged.push(message) })
    check.seen({ server: 'server-b' })
    check.seen({ server: 'server-c' })

    expect([logged.length, logged[0]]).toEqual([1, expect.stringContaining('NUXT_CWA_REDIS_URL')])
  })

  test('is not reported when the row is this server\'s own', () => {
    const logged: string[] = []
    twoServers({ lone: true, server: 'server-a', warn: message => logged.push(message) }).seen({ server: 'server-a' })

    expect(logged).toEqual([])
  })

  test('is not reported on a server linked through Redis, where another owner is ordinary', () => {
    const logged: string[] = []
    twoServers({ lone: false, server: 'server-a', warn: message => logged.push(message) }).seen({ server: 'server-b' })

    expect(logged).toEqual([])
  })
})
