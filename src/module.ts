// Nuxt module for the CWA rich-text editor: registers its components and composable, and keeps its code from visitors.
import { relative } from 'node:path'
import { addComponent, addImports, createResolver, defineNuxtModule, hasNuxtModule } from '@nuxt/kit'
import { keepEditorFromVisitors } from './build/visitor-chunks'

export default defineNuxtModule({
  meta: {
    name: '@cwa/nuxt-tiptap',
    compatibility: { nuxt: '>=4.6.0' },
  },
  setup(_options, nuxt) {
    const { resolve } = createResolver(import.meta.url)
    const editor = resolve('./runtime/tiptap/CwaTipTapEditor.vue')

    addComponent({ name: 'CwaHtmlField', filePath: resolve('./runtime/html-field/CwaHtmlField.vue') })
    addComponent({ name: 'CwaTipTapEditor', filePath: editor })
    addImports({ name: 'useCwaHtmlField', from: resolve('./runtime/html-field/useCwaHtmlField') })
    nuxt.hook('build:manifest', manifest => keepEditorFromVisitors(manifest, relative(nuxt.options.srcDir, editor)))

    nuxt.hook('modules:done', () => {
      if (!hasNuxtModule('@cwa/nuxt')) {
        throw new Error('@cwa/nuxt-tiptap needs @cwa/nuxt: add it to the modules in nuxt.config.ts.')
      }
    })
  },
})
