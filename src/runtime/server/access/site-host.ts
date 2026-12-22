// The site a connection reached, as the proxy names it, and the text named for that site it may open.
import { readSharedTextName } from '../../co-editing/shared-text'

export function siteHost(headers: Headers) {
  return (headers.get('x-forwarded-host') ?? headers.get('host'))?.trim().toLowerCase() || undefined
}

export function textFor(name: string, headers: Headers) {
  const text = readSharedTextName(name)
  const host = siteHost(headers)
  return text && host && text.host.toLowerCase() === host ? text : undefined
}

export interface CwaCollaborationRequest {
  host: string
  headers: Record<string, string>
}
