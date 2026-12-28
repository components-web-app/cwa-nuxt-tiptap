// Checks a connected person's access to the shared texts again while they stay connected, so a person signed out,
// no longer an admin or whose session ended stops reading and changing them within a check or two.
import { createHash } from 'node:crypto'
import type { Extension } from '@hocuspocus/server'
import { statusOf } from '../saving/api-errors'

export const RECHECK_MS = 15_000
export const REFUSED = [401, 403]

export function personKey(host: string, cookie: string) {
  return createHash('sha256').update(`${host} ${cookie}`).digest('base64url')
}

export function createAccess<Who extends { key: string }>({ check, refuse, now = Date.now }: { check: (who: Who) => Promise<unknown>, refuse: (key: string) => void, now?: () => number }) {
  const seen = new Map<string, { good: number, asked: number }>()
  const refused = new Set<string>()
  const asking = new Map<string, Promise<boolean | undefined>>()

  function sendAway(key: string) {
    seen.delete(key)
    refused.add(key)
    refuse(key)
    return false
  }

  async function ask(who: Who, fresh: boolean) {
    try {
      await check(who)
      seen.set(who.key, { good: now(), asked: now() })
      return true
    }
    catch (error) {
      if (REFUSED.includes(statusOf(error)!)) {
        return sendAway(who.key)
      }
      if (fresh) {
        return undefined
      }
      const last = seen.get(who.key) ?? { good: now(), asked: now() }
      seen.set(who.key, { ...last, asked: now() })
      return now() - last.good >= 2 * RECHECK_MS ? sendAway(who.key) : undefined
    }
  }

  function answer(who: Who, fresh: boolean) {
    let answered = asking.get(who.key)
    if (!answered) {
      answered = ask(who, fresh).finally(() => asking.delete(who.key))
      asking.set(who.key, answered)
    }
    return answered
  }

  async function confirm(who: Who, fresh = false): Promise<boolean> {
    if (refused.has(who.key)) {
      return false
    }
    const last = seen.get(who.key)
    if (!fresh && last && now() - last.asked < RECHECK_MS) {
      return true
    }
    return await answer(who, fresh) ?? !fresh
  }

  const extension: Extension = {
    async beforeHandleMessage({ context }) {
      if (!await confirm(context as Who)) {
        throw Object.assign(new Error('Forbidden'), { code: 4403, reason: 'Forbidden' })
      }
    },
  }

  return {
    letIn(who: Who) {
      refused.delete(who.key)
      seen.set(who.key, { good: now(), asked: now() })
    },
    confirm,
    async confirmAll(people: Who[]) {
      const answers = await Promise.all([...new Map(people.map(who => [who.key, who])).values()].map(who => refused.has(who.key) ? false : answer(who, true)))
      if (answers.includes(undefined)) {
        throw new Error('Access could not be checked')
      }
    },
    recheck: (people: Who[]) => Promise.all([...new Map(people.map(who => [who.key, who])).values()].map(who => confirm(who))),
    forget(key: string) {
      seen.delete(key)
      refused.delete(key)
      asking.delete(key)
    },
    size: () => seen.size + refused.size + asking.size,
    extension,
  }
}
