export default defineNuxtConfig({
  modules: ['@cwa/nuxt', '../src/module'],
  runtimeConfig: { cwa: { collaborationSecret: 'the playground\'s secret, for development only' } },
  compatibilityDate: '2026-12-18',
})
