// @vitest-environment node
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { configPaths, configTemplate } from './tiptap-config'

vi.mock('@nuxt/kit', async () => {
  const { existsSync } = await import('node:fs')
  return { addTemplate: vi.fn(), addTypeTemplate: vi.fn(), findPath: async (path: string) => existsSync(`${path}.ts`) ? `${path}.ts` : null }
})

let root: string
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'tiptap-config-'))
  ;['app', 'plain', 'theme'].forEach(layer => mkdirSync(join(root, layer)))
  ;['app', 'theme'].forEach(layer => writeFileSync(join(root, layer, 'tiptap.config.ts'), ''))
})
afterEach(() => rmSync(root, { recursive: true }))

test('finds the file in the app and its layers, base layers first, skipping one without it', async () => {
  expect(await configPaths(['app', 'plain', 'theme'].map(layer => join(root, layer)))).toEqual(['theme', 'app'].map(layer => join(root, layer, 'tiptap.config.ts')))
})

test('imports each file found, and is an empty list with none', () => {
  expect(configTemplate(['/theme.ts', '/app.ts'])).toBe('import config0 from "/theme.ts"\nimport config1 from "/app.ts"\nexport default [config0, config1]')
  expect(configTemplate([])).toBe('export default []')
})
