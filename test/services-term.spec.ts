import { readdirSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, test } from 'vitest'
import { callsOf, importsOf } from './utils/source-rules'

const src = fileURLToPath(new URL('../src/', import.meta.url))
const sources = readdirSync(src, { recursive: true, encoding: 'utf8' }).filter(file => file.endsWith('.ts') && !file.endsWith('.spec.ts'))
const importing = (name: string) => sources.filter(file => importsOf(join(src, file)).some(imported => imported.name === name))
const calling = (called: (name: string) => boolean) => sources.filter(file => callsOf(join(src, file)).some(called))

test('only the term holds the lease, so every owner acts through its term', () => {
  expect(importing('createLease')).toEqual(['runtime/server/owner/term.ts'])
})

test('only the term asks whether it still holds, and everything else checks it at the effect', () => {
  expect([calling(name => name.endsWith('.acting')), calling(name => name === 'core.acting')]).toEqual([['runtime/server/owner/term.ts'], []])
})
