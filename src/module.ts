// Nuxt module for the CWA rich-text editor: registers its components and composable, and keeps its code from visitors.
import { relative } from 'node:path'
import { addComponent, addImports, createResolver, defineNuxtModule } from '@nuxt/kit'
import { addTipTapConfig } from './build/tiptap-config'
import { keepEditorFromVisitors } from './build/visitor-chunks'

export default defineNuxtModule({
  meta: {
    name: '@cwa/nuxt-tiptap',
    compatibility: { nuxt: '>=4.6.4' },
  },
  moduleDependencies: {
    '@cwa/nuxt': { version: '>=2.0.0-alpha.62' },
  },
  setup(_options, nuxt) {
    const { resolve } = createResolver(import.meta.url)
    const editor = resolve('./runtime/tiptap/CwaTipTapEditor.vue')

    addComponent({ name: 'CwaHtmlField', filePath: resolve('./runtime/html-field/CwaHtmlField.vue') })
    addComponent({ name: 'CwaTipTapEditor', filePath: editor })
    addImports({ name: 'useCwaHtmlField', from: resolve('./runtime/html-field/useCwaHtmlField') })
    addImports({ name: 'defineCwaTipTapConfig', from: resolve('./runtime/tiptap/config') })
    addTipTapConfig(nuxt, resolve('./runtime/tiptap/config'))
    nuxt.hooks.beforeEach(({ name, args }) => {
      if (name === 'build:manifest') {
        keepEditorFromVisitors(args[0], relative(nuxt.options.srcDir, editor))
      }
    })
  },
})
