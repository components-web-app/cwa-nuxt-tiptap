import { fileURLToPath } from 'node:url'

export default defineNuxtConfig({
  modules: ['@cwa/nuxt', '../src/module'],
  imports: { imports: [{ name: 'useCwaEvents', from: fileURLToPath(new URL('../test/utils/cwa-events-app', import.meta.url)) }] },
  compatibilityDate: '2026-12-18',
})
