export default defineNuxtConfig({
  modules: ['@cwa/nuxt', '../src/module'],
  compatibilityDate: '2026-12-18',
  telemetry: false,
  runtimeConfig: { public: { cwa: { apiUrl: 'http://127.0.0.1:4950/_api', apiUrlBrowser: 'http://127.0.0.1:4950/_api' } } },
})
