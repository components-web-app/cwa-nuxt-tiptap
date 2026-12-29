import { describe, expect, test } from 'vitest'
import { HOCUSPOCUS_REDIS } from './hocuspocus'

describe('the Redis extension\'s settings', () => {
  test('a room loading while another server holds it waits up to 5 s for that server\'s state', () => {
    expect(HOCUSPOCUS_REDIS.awaitInitialSyncTimeout).toBe(5000)
  })
})
