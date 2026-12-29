import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import { assignmentsOf, callArgumentsOf, callsOf, importsOf } from './utils/source-rules'

const FIXTURE = join(mkdtempSync(join(tmpdir(), 'source-rules-')), 'fixture.ts')
writeFileSync(FIXTURE, `import { createInbox, other as renamed } from '../linking/inbox'\nimport type { Op } from '../../co-editing/protocol'\nimport * as Y from 'yjs'\nimport plain from 'plain'\nimport 'side-effect'\nexport { thing } from './thing'\n\nconst doc = new Y.Doc({ gc: false })\nconst map = new Map\nY.applyUpdate(doc, new Uint8Array())\ncreateInbox<Op>().put(renamed)\ncore.acting()\nx?.acting()\n;(core as any).acting()\nthis.held!.close()\nfunction later() {\n  return plain(doc).value.run()\n}\n`)

test('importsOf names each named import by its exported name, type-only ones included, and nothing else', () => {
  expect(importsOf(FIXTURE)).toEqual([
    { name: 'createInbox', from: '../linking/inbox' },
    { name: 'other', from: '../linking/inbox' },
    { name: 'Op', from: '../../co-editing/protocol' },
  ])
})

test('callsOf names each callee in source order, past optional chains, parentheses, non-null and as', () => {
  expect(callsOf(FIXTURE)).toEqual([
    'new Y.Doc', 'new Map', 'Y.applyUpdate', 'new Uint8Array', 'createInbox<Op>().put', 'createInbox', 'core.acting', 'x.acting', 'core.acting', 'this.held.close', 'plain(doc).value.run', 'plain',
  ])
})

test('importsOf reads a path from the repo root', () => {
  expect(importsOf('src/runtime/server/linking/inbox.spec.ts')).toContainEqual({ name: 'createInbox', from: './inbox' })
})

test('assignmentsOf names what each assignment writes to, in source order, past parentheses and non-null, compound ones included', () => {
  const file = join(mkdtempSync(join(tmpdir(), 'source-rules-')), 'assignments.ts')
  writeFileSync(file, `let total = 0\ntotal += 1\ndoc.clientID = 7\n;(context as any).accepted = []\nthis.held!.ids ??= new Set()\nconst same = doc.clientID === 7\nfunction later() {\n  fork.clientID = next()\n}\n`)

  expect(assignmentsOf(file)).toEqual(['total', 'doc.clientID', 'context.accepted', 'this.held.ids', 'fork.clientID'])
})

test('callArgumentsOf names each call\'s callee and arguments, in source order, past parentheses and non-null', () => {
  const file = join(mkdtempSync(join(tmpdir(), 'source-rules-')), 'arguments.ts')
  writeFileSync(file, `bus.listen(names.op, (raw) => raw)\nthis.held!.put((message as any), 2)\nstop()\n`)

  expect(callArgumentsOf(file)).toEqual([{ callee: 'bus.listen', args: ['names.op', '(raw) => raw'] }, { callee: 'this.held.put', args: ['message', '2'] }, { callee: 'stop', args: [] }])
})
