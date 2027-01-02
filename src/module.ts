// Nuxt module for the CWA rich-text editor: registers only what a site uses, and keeps the editor from visitors.
import { relative } from 'node:path'
import { addComponent, addImports, addPlugin, addServerHandler, addServerImports, addServerPlugin, addServerTemplate, addTypeTemplate, createResolver, defineNuxtModule, useLogger } from '@nuxt/kit'
import { addTipTapConfig, siteConfigModule } from './build/tiptap-config'
import { keepEditorFromVisitors } from './build/visitor-chunks'
import { hostingWarning } from './build/hosting'
import { refuseVueFiles, SERVER_CONFIG } from './build/server-config'
import { serverHooksTypes } from './build/server-hooks'
import { COLLABORATION_ROUTE, OP_ROUTE } from './runtime/co-editing/protocol'
import type {} from '@cwa/nuxt'
import type { CwaCollaborationRequest } from './runtime/server/access/site-host'

export type { CwaCollaborationRequest }

declare module '@cwa/nuxt' {
  interface CwaRuntimeConfig {
    redisUrl: string
    redisPassword: string
  }
}

export default defineNuxtModule({
  meta: {
    name: '@cwa/nuxt-tiptap',
    compatibility: { nuxt: '>=4.6.4' },
  },
  moduleDependencies: {
    '@cwa/nuxt': { version: '>=2.0.0-beta.3 || <0.0.1' },
  },
  setup(_options, nuxt) {
    const { resolve } = createResolver(import.meta.url)
    const editor = resolve('./runtime/editor/CwaTipTapEditor.vue')
    const coEditing = resolve('./runtime/co-editing/co-editing')

    addComponent({ name: 'CwaHtmlField', filePath: resolve('./runtime/html-field/CwaHtmlField.vue') })
    addComponent({ name: 'CwaTipTapEditor', filePath: editor })
    addImports({ name: 'useCwaHtmlField', from: resolve('./runtime/html-field/useCwaHtmlField') })
    addImports({ name: 'defineCwaTipTapConfig', from: resolve('./runtime/editor/config') })
    addTipTapConfig(nuxt, resolve('./runtime/editor/config'))
    addPlugin({ src: resolve('./runtime/co-editing/plugin.client'), mode: 'client' })
    addServerHandler({ route: COLLABORATION_ROUTE, handler: resolve('./runtime/server/route') })
    addServerHandler({ route: OP_ROUTE, method: 'post', handler: resolve('./runtime/server/operations/route') })
    addServerPlugin(resolve('./runtime/server/shutdown'))
    addTypeTemplate({ filename: 'types/cwa-tiptap-server-hooks.d.ts', getContents: () => serverHooksTypes(resolve('./runtime/server/access/site-host')) }, { nitro: true, nuxt: true })
    addServerImports([{ name: 'defineCwaTipTapConfig', from: resolve('./runtime/editor/config') }])
    nuxt.options.runtimeConfig.cwa = Object.assign({ redisUrl: '', redisPassword: '' }, nuxt.options.runtimeConfig.cwa)
    nuxt.options.nitro.experimental = { ...nuxt.options.nitro.experimental, websocket: true }
    addServerTemplate({ filename: SERVER_CONFIG, getContents: () => siteConfigModule(nuxt) })
    nuxt.hook('nitro:config', (config) => {
      config.rollupConfig = { ...config.rollupConfig, plugins: [...[config.rollupConfig?.plugins ?? []].flat(), refuseVueFiles()] }
    })
    nuxt.hook('nitro:init', (nitro) => {
      const warning = hostingWarning(nitro.options.preset)
      if (warning) {
        useLogger('@cwa/nuxt-tiptap').warn(warning)
      }
    })
    nuxt.hooks.beforeEach(({ name, args }) => {
      if (name === 'build:manifest') {
        keepEditorFromVisitors(args[0], [editor, ...['ts', 'js', 'mjs'].map(extension => `${coEditing}.${extension}`)].map(file => relative(nuxt.options.srcDir, file)))
      }
    })
  },
})
