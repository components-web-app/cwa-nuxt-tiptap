// Takes a person's windows out of their relays, as refused or as unconfirmed, by the relay each window joined.
import type { Sessions } from './sessions'

export function createTakeOuts(sessions: Pick<Sessions, 'people' | 'connection' | 'close'>) {
  return {
    async refuse(key: string) {
      for (const person of sessions.people().filter(person => person.key === key)) {
        const connection = sessions.connection(person.id)
        person.relay?.refuse(person.id, { text: person.text, person: person.key })
        connection && sessions.close(person.id, 'refused')
      }
    },
    async unconfirmed(key: string) {
      sessions.people().filter(person => person.key === key).forEach(person => person.relay?.unconfirmed(person.id))
    },
  }
}
