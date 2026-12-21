// What the site's server needs from @cwa/nuxt's public API and does without until it exists.
import { ofetch } from 'ofetch'
import type { $Fetch } from 'ofetch'
import { useRuntimeConfig } from 'nitropack/runtime'
import { cwaApiUrl } from '../cwa-nuxt-requests'

// Asks for: createCwaServerFetch as a public server import.
export function createCwaServerFetch(options: { cookie?: string }): $Fetch {
  return ofetch.create({
    baseURL: cwaApiUrl(useRuntimeConfig() as never),
    headers: { accept: 'application/ld+json,application/json', ...(options.cookie ? { cookie: options.cookie } : {}) },
  })
}
