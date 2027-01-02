// The site a request reached, as the proxy names it, and whether it came from that site's own pages.
export function siteHost(headers: Headers) {
  return (headers.get('x-forwarded-host') ?? headers.get('host'))?.trim().toLowerCase() || undefined
}

export function sameSite(headers: Headers) {
  try {
    return new URL(headers.get('origin') ?? '').host === siteHost(headers)
  }
  catch {
    return false
  }
}
