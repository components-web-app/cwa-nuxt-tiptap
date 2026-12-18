// @vitest-environment node
import { relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadNuxt } from '@nuxt/kit'
import { expect, test } from 'vitest'

test('a site\'s manifest hook sees the editor marked adminOnly, even when the site registered it before this module, so its service worker leaves the editor out', { timeout: 60000 }, async () => {
  const seen: boolean[] = []
  const nuxt = await loadNuxt({
    cwd: fileURLToPath(new URL('../playground/', import.meta.url)),
    ready: true,
    overrides: { hooks: { 'build:manifest': manifest => void seen.push(...Object.values(manifest).map(chunk => !!(chunk as { adminOnly?: boolean }).adminOnly)) } },
  })
  const editor = relative(nuxt.options.srcDir, fileURLToPath(new URL('../src/runtime/tiptap/CwaTipTapEditor.vue', import.meta.url)))

  await nuxt.callHook('build:manifest', { [editor]: { file: 'editor.js' }, 'entry.js': { file: 'entry.js' } })
  await nuxt.close()

  expect(seen).toEqual([true, false])
})
