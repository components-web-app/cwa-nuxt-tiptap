// @vitest-environment node
import { describe, expect, test } from 'vitest'
import { limitMessages, MESSAGE_LIMIT } from './message-limit'

describe('a window\'s message is limited in size', () => {
  const sized = (bytes: number) => ({ update: new Uint8Array(bytes) }) as never

  test('one over 1 MB is refused as forbidden', async () => {
    await expect(limitMessages().beforeHandleMessage!(sized(MESSAGE_LIMIT + 1))).rejects.toMatchObject({ code: 4403 })
  })

  test('one of 1 MB is let through', async () => {
    await expect(limitMessages().beforeHandleMessage!(sized(MESSAGE_LIMIT))).resolves.toBeUndefined()
  })
})
