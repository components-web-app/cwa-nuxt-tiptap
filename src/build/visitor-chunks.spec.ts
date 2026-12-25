import { expect, test } from 'vitest'
import { keepEditorFromVisitors } from './visitor-chunks'

test('no chunk hints at the editor or the action runner the plugin loads, whose own chunks are for admins only, and other chunks keep their hints', () => {
  const manifest = {
    'entry.js': { file: 'entry.js', dynamicImports: ['editor.vue', 'wrap.ts', 'page.vue'] },
    'editor.vue': { file: 'editor.js', dynamicImports: ['popover.vue'] },
    'wrap.ts': { file: 'wrap.js' },
    'page.vue': { file: 'page.js' },
  }

  keepEditorFromVisitors(manifest, ['editor.vue', 'wrap.ts'])

  expect(manifest).toEqual({
    'entry.js': { file: 'entry.js', dynamicImports: ['page.vue'] },
    'editor.vue': { file: 'editor.js', dynamicImports: ['popover.vue'], adminOnly: true },
    'wrap.ts': { file: 'wrap.js', adminOnly: true },
    'page.vue': { file: 'page.js' },
  })
})
