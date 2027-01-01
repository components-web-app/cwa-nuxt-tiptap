// Checks a connected person's access to the shared texts again while they stay connected, so a person signed out,
// no longer an admin or whose session ended stops reading and changing them within a check or two, and one the API could not confirm for two checks is closed to join again, never refused, and kept out until a join lets them in, a take-out of their typing that fails logged and tried again at their next check or when asked for.
import { createHash } from 'node:crypto'
import type { Extension } from '@hocuspocus/server'
import { closeError, SESSION_CLOSES } from '../hooks/closes'
import { statusOf } from '../saving/api-errors'

export const RECHECK_MS = 15_000
export const REFUSED = [401, 403]

export function personKey(host: string, cookie: string) {
  return createHash('sha256').update(`${host} ${cookie}`).digest('base64url')
}

export function createAccess<Who extends { key: string }>({ check, refuse, unconfirmed, failed, now = Date.now }: { check: (who: Who) => Promise<unknown>, refuse: (key: string) => Promise<unknown>, unconfirmed: (key: string) => Promise<unknown>, failed: (error: unknown) => void, now?: () => number }) {
  const seen = new Map<string, { good: number, asked: number }>()
  const refused = new Set<string>()
  const unconfirmedKeys = new Set<string>()
  const asking = new Map<string, Promise<boolean | undefined>>()
  const untaken = new Map<string, (key: string) => Promise<unknown>>()

  async function takeOut(key: string, how: (key: string) => Promise<unknown>) {
    untaken.delete(key)
    try {
      await how(key)
    }
    catch (error) {
      untaken.set(key, how)
      failed(error)
    }
  }

  async function takeOutAgain(key: string) {
    const how = untaken.get(key)
    how && await takeOut(key, how)
  }

  function sendAway(key: string) {
    seen.delete(key)
    refused.add(key)
    void takeOut(key, refuse)
    return false
  }

  async function closeUnconfirmed(key: string) {
    seen.delete(key)
    unconfirmedKeys.add(key)
    await takeOut(key, unconfirmed)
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
      return now() - last.good >= 2 * RECHECK_MS ? closeUnconfirmed(who.key) : undefined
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
    if (refused.has(who.key) || unconfirmedKeys.has(who.key)) {
      await takeOutAgain(who.key)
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
      const who = context as Who
      if (!await confirm(who)) {
        throw refused.has(who.key) ? Object.assign(new Error('Forbidden'), { code: 4403, reason: 'Forbidden' }) : closeError(SESSION_CLOSES.closed)
      }
    },
  }

  return {
    letIn(who: Who) {
      refused.delete(who.key)
      unconfirmedKeys.delete(who.key)
      untaken.delete(who.key)
      seen.set(who.key, { good: now(), asked: now() })
    },
    confirm,
    owed: takeOutAgain,
    recheck: (people: Who[]) => Promise.all([...new Map(people.map(who => [who.key, who])).values()].map(who => confirm(who))),
    forget(key: string) {
      seen.delete(key)
      refused.delete(key)
      unconfirmedKeys.delete(key)
      asking.delete(key)
      untaken.delete(key)
    },
    size: () => seen.size + refused.size + unconfirmedKeys.size + asking.size + untaken.size,
    extension,
  }
}
