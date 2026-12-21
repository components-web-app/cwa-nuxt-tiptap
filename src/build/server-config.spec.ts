import { describe, expect, test } from 'vitest'
import { VUE_IN_SERVER_CONFIG, refuseVueFiles } from './server-config'

describe('the server build of a site\'s tiptap.config', () => {
  test('a Vue file stops it with a message that says what to do', () => {
    expect(() => refuseVueFiles().load('/site/app/components/Callout.vue')).toThrow(VUE_IN_SERVER_CONFIG)
    expect(() => refuseVueFiles().load('/site/app/components/Callout.vue?vue&type=style')).toThrow(VUE_IN_SERVER_CONFIG)
  })

  test('other files load as usual', () => {
    expect(refuseVueFiles().load('/site/app/tiptap.config.ts')).toBeUndefined()
    expect(refuseVueFiles().load('/site/app/vue-helpers.ts')).toBeUndefined()
  })
})
