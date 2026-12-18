import { fileURLToPath } from 'node:url'
import { defineVitestConfig } from '@nuxt/test-utils/config'

export default defineVitestConfig({
  test: {
    environment: 'happy-dom',
    environmentOptions: {
      nuxt: { rootDir: fileURLToPath(new URL('./playground/', import.meta.url)) },
    },
    include: ['src/**/*.spec.ts', 'test/**/*.spec.ts'],
  },
})
