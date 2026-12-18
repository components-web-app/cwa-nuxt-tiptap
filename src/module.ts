// Nuxt module for the CWA rich-text editor: checks it is used beside @cwa/nuxt.
import { defineNuxtModule, hasNuxtModule } from '@nuxt/kit'

export default defineNuxtModule({
  meta: {
    name: '@cwa/nuxt-tiptap',
    compatibility: { nuxt: '>=4.6.0' },
  },
  setup(_options, nuxt) {
    nuxt.hook('modules:done', () => {
      if (!hasNuxtModule('@cwa/nuxt')) {
        throw new Error('@cwa/nuxt-tiptap needs @cwa/nuxt: add it to the modules in nuxt.config.ts.')
      }
    })
  },
})
