import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vitest/config'
import type { TestUserConfig } from 'vitest/config'
import { defineVitestProject } from '@nuxt/test-utils/config'

const isolated = { restoreMocks: true, unstubGlobals: true, unstubEnvs: true } satisfies TestUserConfig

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
          server: { deps: { inline: ['@cwa/nuxt'] } },
          include: ['src/runtime/server/**/*.spec.ts', 'src/runtime/co-editing/**/*.spec.ts', 'src/build/**/*.spec.ts', 'test/*.spec.ts', 'test/scripts/**/*.spec.ts'],
          exclude: nuxtSpecs,
        },
      },
      {
        test: {
          ...isolated,
          name: 'happy-dom',
          environment: 'happy-dom',
          include: ['src/runtime/tiptap/**/*.spec.ts'],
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
