import { readdirSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, test } from 'vitest'
import { assignmentsOf } from './utils/source-rules'

const src = fileURLToPath(new URL('../src/', import.meta.url))
const sources = readdirSync(src, { recursive: true, encoding: 'utf8' }).filter(file => file.endsWith('.ts') && !file.endsWith('.spec.ts'))
const assigning = (property: string) => sources.filter(file => assignmentsOf(join(src, file)).some(target => target.endsWith(`.${property}`)))

test('no file but the auth hook gives a connection its editor IDs', () => {
  expect(assigning('ids').filter(file => file !== 'runtime/server/hooks/auth.ts')).toEqual([])
})

test('only the update guard records the IDs a connection\'s update was accepted under', () => {
  expect(assigning('accepted')).toEqual(['runtime/server/text/update-guard.ts'])
})

test('on the server only a fork or a seed sets the editor ID a doc writes under, so every doc the server writes into uses an ID no grant names', () => {
  expect(assigning('clientID').filter(file => file.startsWith('runtime/server/'))).toEqual(['runtime/server/text/fork.ts', 'runtime/server/text/y-document.ts'])
})
