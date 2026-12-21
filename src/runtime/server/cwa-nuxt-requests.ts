// What the site's server needs from @cwa/nuxt's public API and does without until it exists.
import { ofetch } from 'ofetch'
import type { $Fetch } from 'ofetch'
import { useRuntimeConfig } from 'nitropack/runtime'
import { cwaApiUrl } from '../cwa-nuxt-requests'

// Asks for: createCwaServerFetch as a public server import.
export function createCwaServerFetch(options: { cookie?: string }): $Fetch {
  const base = new URL(cwaApiUrl(useRuntimeConfig() as never))
  const prefix = base.pathname.replace(/\/$/, '')
  return ofetch.create({
    baseURL: base.href,
    headers: { accept: 'application/ld+json,application/json', ...(options.cookie ? { cookie: options.cookie } : {}) },
    onRequest(context) {
      if (prefix && typeof context.request === 'string' && context.request.startsWith(`${prefix}/`)) {
        context.options.baseURL = base.origin
      }
    },
  })
}
