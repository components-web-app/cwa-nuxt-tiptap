import { expect, test } from 'vitest'
import { keepEditorFromVisitors } from './visitor-chunks'

test('no chunk hints at the editor, whose own chunk is for admins only, and other chunks keep their hints', () => {
  const manifest = {
    'entry.js': { file: 'entry.js', dynamicImports: ['editor.vue', 'page.vue'] },
    'editor.vue': { file: 'editor.js', dynamicImports: ['popover.vue'] },
    'page.vue': { file: 'page.js' },
  }

  keepEditorFromVisitors(manifest, 'editor.vue')

  expect(manifest).toEqual({
    'entry.js': { file: 'entry.js', dynamicImports: ['page.vue'] },
    'editor.vue': { file: 'editor.js', dynamicImports: ['popover.vue'], adminOnly: true },
    'page.vue': { file: 'page.js' },
  })
})
