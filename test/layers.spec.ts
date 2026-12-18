// @vitest-environment node
import { readdirSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { describe, expect, test } from 'vitest'

const src = fileURLToPath(new URL('../src/', import.meta.url))

function imports(folder: string) {
  return readdirSync(join(src, folder), { recursive: true, encoding: 'utf8' })
    .filter(file => /\.(?:ts|vue)$/.test(file) && !file.endsWith('.spec.ts'))
    .flatMap(file => [...readFileSync(join(src, folder, file), 'utf8').matchAll(/(?:from|import\()\s*'([^']+)'/g)].map(match => `${file}: ${match[1]}`))
}

describe('the layers of the package', () => {
  test.each(['runtime/html-field', 'runtime/co-editing'])('nothing in %s imports TipTap or ProseMirror, so another editor can reuse it', (folder) => {
    expect(imports(folder)).not.toEqual([])
    expect(imports(folder).filter(line => /@tiptap|prosemirror/i.test(line))).toEqual([])
  })

  test('the co-editing layer imports nothing from the editor', () => {
    expect(imports('runtime/co-editing').filter(line => line.includes('/tiptap/'))).toEqual([])
  })

  test('nothing imports from #cwa outside its public composables', () => {
    expect(imports('.').filter(line => / #cwa/.test(line) && !line.includes(' #cwa/composables/'))).toEqual([])
  })
})
