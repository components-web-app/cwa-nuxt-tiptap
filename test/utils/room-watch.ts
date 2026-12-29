// Fails a test whose world's live room changed from anything but its room entry, under an origin the world doesn't count as a window's connection, another server's state or its own load.
import { afterEach } from 'vitest'
import type * as Y from 'yjs'

const ENTRY = '/runtime/server/text/room-entry.ts'
const outside: string[] = []

afterEach(() => {
  const found = outside.splice(0)
  if (found.length) {
    throw new Error(`A live room changed outside its room entry:\n\n${found.join('\n\n')}`)
  }
})

function stack() {
  const limit = Error.stackTraceLimit
  Error.stackTraceLimit = Infinity
  const trace = new Error('outside room entry').stack ?? ''
  Error.stackTraceLimit = limit
  return trace
}

export function watchRoom(doc: Y.Doc, allowed: (origin: unknown) => boolean) {
  doc.on('update', (_update: Uint8Array, origin: unknown) => {
    if (allowed(origin)) {
      return
    }
    const trace = stack()
    trace.includes(ENTRY) || outside.push(`origin ${JSON.stringify(origin) ?? String(origin)}\n${trace}`)
  })
}
