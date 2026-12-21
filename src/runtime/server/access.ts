// Checks a connected person's access to the shared texts again while they stay connected, so a person signed out,
// no longer an admin or whose session ended stops reading and changing them within a minute.
import type { Extension } from '@hocuspocus/server'
import { statusOf } from './shared-field'

export const RECHECK_MS = 60_000
const REFUSED = [401, 403]

export function createAccess({ check, refuse, now = Date.now }: { check: (cookie: string) => Promise<unknown>, refuse: (cookie: string) => void, now?: () => number }) {
  const checked = new Map<string, number>()
  const refused = new Set<string>()
  const asking = new Map<string, Promise<boolean>>()
  const changers = new Map<string, Set<string>>()

  async function ask(cookie: string) {
    try {
      await check(cookie)
      checked.set(cookie, now())
      return true
    }
    catch (error) {
      if (!REFUSED.includes(statusOf(error)!)) {
        return true
      }
      checked.delete(cookie)
      refused.add(cookie)
      refuse(cookie)
      return false
    }
  }

  function confirm(cookie: string, fresh = false): Promise<boolean> {
    if (refused.has(cookie)) {
      return Promise.resolve(false)
    }
    if (!fresh && now() - (checked.get(cookie) ?? -Infinity) < RECHECK_MS) {
      return Promise.resolve(true)
    }
    let answer = asking.get(cookie)
    if (!answer) {
      answer = ask(cookie).finally(() => asking.delete(cookie))
      asking.set(cookie, answer)
    }
    return answer
  }

  const extension: Extension = {
    async beforeHandleMessage({ context }) {
      if (!await confirm(context.cookie)) {
        throw Object.assign(new Error('Forbidden'), { code: 4403, reason: 'Forbidden' })
      }
    },
  }

  return {
    letIn(cookie: string) {
      refused.delete(cookie)
      checked.set(cookie, now())
    },
    confirm,
    changedBy(text: string, cookie: string) {
      changers.set(text, (changers.get(text) ?? new Set()).add(cookie))
    },
    async confirmChanges(text: string) {
      const since = changers.get(text) ?? new Set()
      changers.delete(text)
      await Promise.all([...since].map(cookie => confirm(cookie, true)))
    },
    recheck: (cookies: string[]) => Promise.all([...new Set(cookies)].map(cookie => confirm(cookie))),
    extension,
  }
}
