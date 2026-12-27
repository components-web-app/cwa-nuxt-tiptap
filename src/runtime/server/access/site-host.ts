// The site a connection reached, as the proxy names it, a request's headers as one set, whether a browser request came from that site's own pages, by its origin or the browser's same-origin mark, and the text named for that site it may open.
import { readSharedTextName } from '../../co-editing/shared-text'

export function siteHost(headers: Headers) {
  return (headers.get('x-forwarded-host') ?? headers.get('host'))?.trim().toLowerCase() || undefined
}

export const headersOf = (raw: Record<string, string | string[] | undefined>) => new Headers(Object.entries(raw).flatMap(([name, value]): [string, string][] => value === undefined ? [] : [[name, String(value)]]))

export function sameSite(headers: Headers) {
  if (headers.get('sec-fetch-site') === 'same-origin') {
    return true
  }
  const origin = headers.get('origin')
  try {
    return !!origin && new URL(origin).host === siteHost(headers)
  }
  catch {
    return false
  }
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
