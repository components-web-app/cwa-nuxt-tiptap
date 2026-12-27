// Takes from a window's awareness only the states and removals of the editor IDs its join's grants name as its own, each caret naming its user, and nothing from a connection that is nobody's.
import type { Extension } from '@hocuspocus/server'
import { isPerson } from '../hooks/sessions'

export function guardAwareness(): Extension {
  return {
    async beforeHandleAwareness({ connection, context, states, removedClients }) {
      if (!connection) {
        return
      }
      const person = isPerson(context) ? context : undefined
      new Set([...states.keys(), ...removedClients]).forEach((id) => {
        if (!person?.ids.has(id)) {
          states.delete(id)
          removedClients.delete(id)
        }
      })
      states.forEach((state, id) => {
        const caret = state.user
        caret && typeof caret === 'object' && states.set(id, { ...state, user: { ...caret, userId: person!.user } })
      })
    },
  }
}
