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
      const ids = [...new Set([...states.keys(), ...removedClients])]
      const owners = isPerson(context) ? await Promise.all(ids.map(id => authorsOf(context).owner(id))).catch(() => []) : []
      ids.forEach((id, at) => {
        if (owners[at] !== (context as Person).user) {
          states.delete(id)
          removedClients.delete(id)
        }
      })
      states.forEach((state, id) => {
        const user = state.user
        user && typeof user === 'object' && states.set(id, { ...state, user: { ...user, userId: (context as Person).user } })
      })
    },
  }
}
