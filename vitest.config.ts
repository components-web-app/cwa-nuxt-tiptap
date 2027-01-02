import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vitest/config'
import type { TestUserConfig } from 'vitest/config'
import { defineVitestProject } from '@nuxt/test-utils/config'

const isolated = { restoreMocks: true, unstubGlobals: true, unstubEnvs: true } satisfies TestUserConfig

const nuxtSpecs = ['src/runtime/html-field/**/*.spec.ts', 'src/runtime/editor/**/*.nuxt.spec.ts', 'src/runtime/co-editing/**/*.nuxt.spec.ts']

export default defineConfig({
  test: {
    projects: [
      {
        test: {
          ...isolated,
          name: 'node',
          environment: 'node',
          server: { deps: { inline: ['@cwa/nuxt'] } },
          include: ['src/runtime/server/**/*.spec.ts', 'src/build/**/*.spec.ts', 'test/*.spec.ts', 'test/scripts/**/*.spec.ts'],
        },
      },
      {
        test: {
          ...isolated,
          name: 'happy-dom',
          environment: 'happy-dom',
          include: ['src/runtime/editor/**/*.spec.ts', 'src/runtime/co-editing/**/*.spec.ts'],
          exclude: nuxtSpecs,
        },
      },
      await defineVitestProject({
        test: {
          ...isolated,
          name: 'nuxt',
          include: nuxtSpecs,
          environmentOptions: { nuxt: { rootDir: fileURLToPath(new URL('./playground/', import.meta.url)) } },
        },
      }),
    ],
  },
})
