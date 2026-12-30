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
  mkdirSync(join(app, 'node_modules/@cwa/nuxt'), { recursive: true })
  symlinkSync(join(root, 'node_modules/nuxt'), join(app, 'node_modules/nuxt'))
})
afterEach(() => rmSync(app, { recursive: true }))

function withCwaNuxt(name: string, version: string) {
  const installed = join(app, 'node_modules/@cwa/nuxt')
  writeFileSync(join(installed, 'package.json'), JSON.stringify({ name, version, type: 'module', main: 'index.mjs' }))
  writeFileSync(join(installed, 'index.mjs'), 'export default () => {}')
  return loadNuxt({ cwd: app, ready: true, overrides: { modules: ['@cwa/nuxt', join(root, 'src/module')] } })
}

test.each(['2.0.0-alpha.88', '2.0.0-beta.1', '2.0.0-beta.2'])('@cwa/nuxt %s, without the action events or a selection that follows to the live version after someone else deletes its draft, stops the build, naming the version found and the one needed', async (version) => {
  await expect(withCwaNuxt('@cwa/nuxt', version)).rejects.toThrow(`\`${version}\`) does not satisfy \`>=2.0.0-beta.3`)
})

test('@cwa/nuxt 2.0.0-beta.3 builds', async () => {
  const nuxt = await withCwaNuxt('@cwa/nuxt', '2.0.0-beta.3')

  await nuxt.close()
})

test('the module\'s edge release installed as @cwa/nuxt, whose versions start 0.0.0-, builds', async () => {
  const nuxt = await withCwaNuxt('@cwa/nuxt-edge', '0.0.0-29967387.d49a566')

  await nuxt.close()
})
