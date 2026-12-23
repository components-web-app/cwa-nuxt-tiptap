// Carries what each server of a test is doing with a text straight to the others, as Redis would: each sends only its own, and never what it heard; and stands in for a linked server that sends its own only when told.
import { applyAwarenessUpdate, encodeAwarenessUpdate } from 'y-protocols/awareness'
import { createRecords } from '../../src/runtime/server/text/records'
import { createServerStates, setMine } from '../../src/runtime/server/text/server-state'
import type { ServerState, ServerStates } from '../../src/runtime/server/text/server-state'

const REDIS = { source: 'redis' }
const own = (states: ServerStates) => encodeAwarenessUpdate(states, [states.clientID])

export function linkStates(...all: ServerStates[]) {
  const send = (from: ServerStates) => all.filter(to => to !== from).forEach(to => applyAwarenessUpdate(to, own(from), REDIS))
  all.forEach(from => from.on('update', (_: unknown, origin: unknown) => origin !== REDIS && origin !== 'timeout' && send(from)))
  all.forEach(send)
}

export function sendOwn(from: ServerStates, to: ServerStates) {
  applyAwarenessUpdate(to, own(from), REDIS)
}

export function silentServer(states: ServerStates) {
  const peer = createServerStates(createRecords())
  return {
    set(patch: Partial<ServerState>) {
      setMine(peer, patch)
      sendOwn(peer, states)
    },
  }
}
