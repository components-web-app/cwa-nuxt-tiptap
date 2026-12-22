// @vitest-environment node
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadNuxt } from '@nuxt/kit'
import { afterEach, beforeEach, expect, test } from 'vitest'

const root = fileURLToPath(new URL('../', import.meta.url))
let app: string

beforeEach(() => {
  app = realpathSync(mkdtempSync(join(tmpdir(), 'old-cwa-nuxt-')))
  const installed = join(app, 'node_modules/@cwa/nuxt')
  mkdirSync(installed, { recursive: true })
  symlinkSync(join(root, 'node_modules/nuxt'), join(app, 'node_modules/nuxt'))
  writeFileSync(join(installed, 'package.json'), JSON.stringify({ name: '@cwa/nuxt', version: '2.0.0-alpha.85', type: 'module', main: 'index.mjs' }))
  writeFileSync(join(installed, 'index.mjs'), 'export default () => {}')
})
afterEach(() => rmSync(app, { recursive: true }))

test('an older @cwa/nuxt stops the build, naming the version found and the one needed', async () => {
  const modules = ['@cwa/nuxt', join(root, 'src/module')]

  await expect(loadNuxt({ cwd: app, ready: true, overrides: { modules } })).rejects.toThrow('`2.0.0-alpha.85`) does not satisfy `>=2.0.0-alpha.86`')
})
