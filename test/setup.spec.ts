// @vitest-environment nuxt
import { expect, test } from 'vitest'
import { useCwa } from '#imports'

test('specs run in a Nuxt app with @cwa/nuxt installed', () => {
  expect(useCwa().admin.isEditing).toBe(false)
})
