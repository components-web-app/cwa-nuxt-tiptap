// Waits, for up to 2 s, until the owner's room holds every acked server's typing from before the lock, then cuts the windows of any server whose typing still hasn't arrived.
import * as Y from 'yjs'
import type { OwnerCore } from '../owner/core'
import type { Run } from './pipeline'
import { waitUntil } from './lock'

export const COVER_MS = 2000

function covers(doc: Y.Doc, sv: Map<number, number>) {
  const held = Y.decodeStateVector(Y.encodeStateVector(doc))
  return [...sv].every(([client, clock]) => (held.get(client) ?? 0) >= clock)
}

export async function cover(core: OwnerCore, run: Run) {
  const doc = core.room().doc
  const missing = () => [...run.acks.values()].filter(ack => !covers(doc, ack.sv))
  const poke = () => run.poke()
  doc.on('update', poke)
  try {
    await waitUntil(core.clock, run, COVER_MS, () => !missing().length)
  }
  finally {
    doc.off('update', poke)
  }
  const conns = missing().flatMap(ack => [...ack.conns])
  if (conns.length) {
    core.send({ type: 'cut', opId: run.started.opId, conns })
    core.log('cut', { op: run.started.opId, kind: run.started.kind, cut: conns.length })
  }
}
