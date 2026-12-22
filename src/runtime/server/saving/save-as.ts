// Picks whose cookie a save goes out with: only somebody who typed since the last save and whose cookie is still in hand, never anybody else.
import { statusOf } from '../text/shared-field'

const REFUSED = [401, 403]

export class NobodyToSaveAs extends Error {
  override name = 'NobodyToSaveAs'
  constructor() {
    super('Nobody who typed is there to save as')
  }
}

interface Who { key: string, cookie: string }

interface ActDeps<P> {
  confirm: (person: P) => Promise<boolean>
  sendAway: (key: string) => void
}

interface SaveAsDeps<P> extends ActDeps<P> {
  report: <T>(person: P, save: () => Promise<T>) => Promise<T>
}

function holding<P extends Who>(person: Partial<P> | undefined): person is P {
  return !!person?.key && !!person.cookie
}

export function whoTyped<P extends Who>(typed: string[], people: P[], last: Partial<P> | undefined) {
  const usable = new Map([...(holding(last) ? [last] : []), ...people].filter(holding).reverse().map(person => [person.key, person]))
  const first = holding(last) && typed.includes(last.key) ? [last.key] : []
  return [...new Set([...first, ...typed])].flatMap(key => usable.has(key) ? [usable.get(key)!] : [])
}

async function refusedAway<P extends Who, T>(person: P, { sendAway }: ActDeps<P>, act: (cookie: string) => Promise<T>) {
  try {
    return await act(person.cookie)
  }
  catch (error) {
    REFUSED.includes(statusOf(error)!) && sendAway(person.key)
    throw error
  }
}

export async function actAs<P extends Who, T>(person: P, deps: ActDeps<P>, act: (cookie: string) => Promise<T>): Promise<T | undefined> {
  return await deps.confirm(person) ? refusedAway(person, deps, act) : undefined
}

export async function saveAs<P extends Who, T>(typed: string[], people: P[], last: Partial<P> | undefined, deps: SaveAsDeps<P>, act: (cookie: string) => Promise<T>): Promise<T> {
  for (const person of whoTyped(typed, people, last)) {
    if (await deps.confirm(person)) {
      return refusedAway(person, deps, cookie => deps.report(person, () => act(cookie)))
    }
  }
  throw new NobodyToSaveAs()
}
