import { fileURLToPath } from 'node:url'
import { defineVitestConfig } from '@nuxt/test-utils/config'

export default defineVitestConfig({
  resolve: { alias: { '#tiptap-server-config': fileURLToPath(new URL('./test/utils/no-site-configs.ts', import.meta.url)) } },
  test: {
    environment: 'happy-dom',
    environmentOptions: {
      nuxt: {
        rootDir: fileURLToPath(new URL('./playground/', import.meta.url)),
        overrides: { imports: { transform: { exclude: [/\/src\/runtime\/server\//] } } },
      },
    },
    include: ['src/**/*.spec.ts', 'test/**/*.spec.ts'],
  },
})
