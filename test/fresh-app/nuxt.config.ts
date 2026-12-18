export default defineNuxtConfig({
  modules: ['@cwa/nuxt', '@cwa/nuxt-tiptap'],
  runtimeConfig: {
    public: { cwa: { apiUrl: 'http://127.0.0.1:3312/_api', apiUrlBrowser: 'http://127.0.0.1:3312/_api' } },
  },
  typescript: { strict: process.env.STRICT !== 'false' },
})
