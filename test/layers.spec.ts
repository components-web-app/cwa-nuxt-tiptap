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

  test('nothing in the server imports the tab\'s socket, so a window\'s record of its unsaved words never reaches it', () => {
    expect(imports('runtime/server')).not.toEqual([])
    expect(imports('runtime/server').filter(line => /co-editing\/socket(?:\.[jt]s)?$/.test(line))).toEqual([])
  })

  test('nothing imports from #cwa outside its public composables', () => {
    expect(imports('.').filter(line => / #cwa/.test(line) && !line.includes(' #cwa/composables/'))).toEqual([])
  })
})

test('every class in the components is the package\'s own, styled by its own CSS, because an app\'s Tailwind does not read node_modules', () => {
  const files = readdirSync(join(src, 'runtime'), { recursive: true, encoding: 'utf8' }).filter(file => file.endsWith('.vue')).map(file => readFileSync(join(src, 'runtime', file), 'utf8'))
  const used = files.flatMap(file => [...file.matchAll(/ class="([^"]+)"/g), ...file.matchAll(/'(cwa-[\w-]+)':/g)].flatMap(match => match[1]!.split(' ')))
  const css = files.join('\n')

  expect(used).not.toEqual([])
  expect([...new Set(used)].filter(name => !name.startsWith('cwa-') || !css.includes(`.${name}`))).toEqual([])
})
