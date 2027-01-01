// Takes a person's windows out of their relays, as refused or as unconfirmed, by the relay each window joined, every window on its own, so one that fails, or has no relay, leaves the others taken out and the first failure thrown for the take-out to be owed.
import type { Relay } from '../relay/relay'
import type { Person, Sessions } from './sessions'

export function createTakeOuts(sessions: Pick<Sessions, 'people' | 'connection' | 'close'>) {
  function each(key: string, takeOut: (person: Person, relay: Relay) => void) {
    const failures: unknown[] = []
    for (const person of sessions.people().filter(person => person.key === key)) {
      try {
        if (!person.relay) {
          throw new Error('A window has no relay to be taken out of')
        }
        takeOut(person, person.relay)
      }
      catch (error) {
        failures.push(error)
      }
    }
    if (failures.length) {
      throw failures[0]
    }
  }

  return {
    async refuse(key: string) {
      each(key, (person, relay) => {
        const connection = sessions.connection(person.id)
        relay.refuse(person.id, { text: person.text, person: person.key })
        connection && sessions.close(person.id, 'refused')
      })
    },
    async unconfirmed(key: string) {
      each(key, (person, relay) => relay.unconfirmed(person.id))
    },
  }
}
