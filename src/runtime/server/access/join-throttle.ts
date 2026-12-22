// Refuses joins from an address that failed to join too often in the last minute, before the API is asked, and never bans it.
export class JoinRefused extends Error {
  constructor(cause?: unknown) {
    super('', { cause })
  }
}

export function createJoinThrottle({ limit, windowMs, now = Date.now }: { limit: number, windowMs: number, now?: () => number }) {
  const failures = new Map<string, number[]>()
  let swept = now()

  function recent(address: string) {
    const kept = (failures.get(address) ?? []).filter(at => at > now() - windowMs)
    kept.length ? failures.set(address, kept) : failures.delete(address)
    return kept
  }

  function failed(address: string) {
    if (now() - swept > windowMs) {
      swept = now()
      ;[...failures.keys()].forEach(recent)
    }
    failures.set(address, [...recent(address), now()])
  }

  return {
    async join<T>(address: string, authenticate: () => Promise<T>, known: boolean): Promise<T> {
      if (!known && recent(address).length >= limit) {
        throw new JoinRefused()
      }
      try {
        return await authenticate()
      }
      catch (error) {
        failed(address)
        throw new JoinRefused(error)
      }
    },
    size: () => failures.size,
  }
}
