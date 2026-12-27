// Takes from a window's awareness only the states and removals of editor IDs its user owns, each caret naming that user, and nothing from a connection that is nobody's.
import type { Extension } from '@hocuspocus/server'
import { isPerson } from '../hooks/sessions'
import type { Person } from '../hooks/sessions'
import type { Authors } from './authors'

export function guardAwareness({ authorsOf }: { authorsOf: (person: Person) => Pick<Authors, 'owner'> }): Extension {
  return {
    async beforeHandleAwareness({ connection, context, states, removedClients }) {
      if (!connection) {
        return
      }
      const user = isPerson(context) ? context.user : undefined
      const ids = [...new Set([...states.keys(), ...removedClients])]
      const owners = isPerson(context) ? await Promise.all(ids.map(id => authorsOf(context).owner(id))).catch(() => []) : []
      ids.forEach((id, at) => {
        if (!user || owners[at] !== user) {
          states.delete(id)
          removedClients.delete(id)
        }
      })
      states.forEach((state, id) => {
        const caret = state.user
        caret && typeof caret === 'object' && states.set(id, { ...state, user: { ...caret, userId: user } })
      })
    },
  }
}
