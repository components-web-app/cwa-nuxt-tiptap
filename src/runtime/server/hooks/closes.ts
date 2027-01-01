// The ways the server ends one window's session, each a close code and the reason the window reads, since a session's close reaches the browser with its reason alone.
import { REDIS_REASON, TRY_AGAIN_REASON, UNAPPLIED_REASON } from '../../co-editing/shared-text'

export const SESSION_CLOSES = {
  seen: { code: 4403, reason: 'cwa:seen' },
  plain: { code: 4403, reason: 'cwa:no-session' },
  closed: { code: 4403, reason: 'cwa:closed' },
  cut: { code: 4408, reason: 'cwa:cut' },
  gone: { code: 4410, reason: 'cwa:gone' },
  expired: { code: 4408, reason: 'cwa:expired' },
  lineage: { code: 4409, reason: 'cwa:lineage' },
  redis: { code: 1013, reason: REDIS_REASON },
  tryAgain: { code: 1013, reason: TRY_AGAIN_REASON },
  unapplied: { code: 4422, reason: UNAPPLIED_REASON },
} as const

export type SessionClose = typeof SESSION_CLOSES[keyof typeof SESSION_CLOSES]

export const closeError = (close: SessionClose) => Object.assign(new Error(close.reason), close)
