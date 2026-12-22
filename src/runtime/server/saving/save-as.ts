// Picks whose cookie a save goes out with: somebody still connected first, the one who typed and has gone only when nobody is.
import { statusOf } from '../text/shared-field'

const REFUSED = [401, 403]

export class NobodyToSaveAs extends Error {
  override name = 'NobodyToSaveAs'
  constructor() {
    super('Nobody is there to save as')
  }
}

interface Who { key: string, cookie: string }

interface SaveAsDeps<P> {
  confirm: (person: P) => Promise<boolean>
  ask: (person: P) => Promise<boolean | undefined>
  sendAway: (key: string) => void
  report: <T>(save: () => Promise<T>) => Promise<T>
}

function isPerson<P extends Who>(person: Partial<P> | undefined): person is P {
  return !!person?.key && !!person.cookie
}

function order<P extends Who>(here: P[], last: Partial<P> | undefined) {
  const connected = new Map(here.filter(isPerson).map(person => [person.key, person]))
  const first = isPerson(last) && connected.get(last.key)
  const rest = [...connected.values()].filter(person => person !== first)
  const gone = isPerson(last) && !connected.has(last.key) ? [{ person: last, gone: true }] : []
  return [...(first ? [first] : []), ...rest].map(person => ({ person, gone: false })).concat(gone)
}

export async function saveAs<P extends Who, T>(here: P[], last: Partial<P> | undefined, { confirm, ask, sendAway, report }: SaveAsDeps<P>, act: (cookie: string) => Promise<T>): Promise<T> {
  const usable = async ({ person, gone }: { person: P, gone: boolean }) => {
    if (!gone) {
      return confirm(person)
    }
    const answer = await ask(person)
    if (answer === undefined) {
      throw new Error('Access could not be checked')
    }
    return answer
  }
  const candidates = order(here, last)
  let next = 0
  const take = async () => {
    for (; next < candidates.length; next++) {
      if (await usable(candidates[next]!)) {
        return candidates[next++]!.person
      }
    }
  }
  const first = await take()
  if (!first) {
    throw new NobodyToSaveAs()
  }
  return report(async () => {
    let refusal: unknown
    for (let person: P | undefined = first; person; person = await take()) {
      try {
        return await act(person.cookie)
      }
      catch (error) {
        if (!REFUSED.includes(statusOf(error)!)) {
          throw error
        }
        refusal = error
        sendAway(person.key)
      }
    }
    throw refusal
  })
}
