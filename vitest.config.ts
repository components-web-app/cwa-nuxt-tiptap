import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vitest/config'
import type { TestUserConfig } from 'vitest/config'
import { defineVitestProject } from '@nuxt/test-utils/config'

const isolated = { restoreMocks: true, unstubGlobals: true, unstubEnvs: true } satisfies TestUserConfig

const domSpecs = ['src/runtime/tiptap/**/*.spec.ts', 'src/runtime/co-editing/socket.spec.ts', 'src/runtime/co-editing/connection.spec.ts', 'src/runtime/co-editing/lock.spec.ts', 'src/runtime/co-editing/conflict.spec.ts']

const nuxtSpecs = [
  'src/runtime/html-field/**/*.spec.ts',
  'src/runtime/tiptap/CwaTipTapEditor*.spec.ts',
  'src/runtime/tiptap/touch-panel.spec.ts',
  'test/setup.spec.ts',
]

export default defineConfig({
  test: {
    projects: [
      {
        resolve: { alias: { '#tiptap-server-config': fileURLToPath(new URL('./test/utils/no-site-configs.ts', import.meta.url)) } },
        test: {
          ...isolated,
          name: 'node',
          environment: 'node',
          server: { deps: { inline: ['@cwa/nuxt', 'y-protocols', 'lib0'] } },
          setupFiles: ['test/utils/seeded-random.ts', 'test/utils/awareness-clock.ts'],
          include: ['src/runtime/server/**/*.spec.ts', 'src/runtime/co-editing/**/*.spec.ts', 'src/build/**/*.spec.ts', 'test/*.spec.ts', 'test/contract/**/*.spec.ts', 'test/scripts/**/*.spec.ts'],
          exclude: [...nuxtSpecs, ...domSpecs],
        },
      },
      {
        test: {
          ...isolated,
          name: 'happy-dom',
          environment: 'happy-dom',
          include: domSpecs,
          exclude: nuxtSpecs,
        },
      },
      await defineVitestProject({
        test: {
          ...isolated,
          name: 'nuxt',
          include: nuxtSpecs,
          environmentOptions: {
            nuxt: {
              rootDir: fileURLToPath(new URL('./playground/', import.meta.url)),
              overrides: { imports: { transform: { exclude: [/\/src\/runtime\/server\//] } } },
            },
          },
        },
      }),
    ],
  },
})
