export default defineNuxtConfig({
  modules: ['@cwa/nuxt', '../../../src/module'],
  runtimeConfig: { public: { cwa: { apiUrl: 'http://127.0.0.1:4950/_api', apiUrlBrowser: 'http://127.0.0.1:4961/fake/_api' } } },
  routeRules: { '/fake/**': { proxy: 'http://127.0.0.1:4950/**' } },
  compatibilityDate: '2026-12-18',
  telemetry: false,
})
