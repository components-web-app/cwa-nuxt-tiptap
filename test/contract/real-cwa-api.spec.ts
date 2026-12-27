// @vitest-environment node
import { describe, test, vi } from 'vitest'
import { createCwaServerFetch } from '@cwa/nuxt/server'
import { cwaApiContract } from './cwa-api.contract'

const API = process.env.CWA_CONTRACT_API
const config = vi.hoisted(() => ({ cwa: { apiUrl: process.env.CWA_CONTRACT_API ?? '' }, public: {} }))
vi.mock('nitropack/runtime', () => ({ useRuntimeConfig: () => config }))

const base = API ? new URL(API).pathname.replace(/\/$/, '') : ''

if (API) {
  cwaApiContract(`the API at ${API}`, async () => ({
    fetchFor: (cookie: string) => createCwaServerFetch({ cookie }) as never,
    admin: process.env.CWA_CONTRACT_COOKIE ?? '',
    user: process.env.CWA_CONTRACT_USER_COOKIE,
    components: process.env.CWA_CONTRACT_COMPONENTS ?? `${base}/component/html_contents`,
    plainComponents: process.env.CWA_CONTRACT_PLAIN_COMPONENTS,
    me: `${base}/me`,
    missing: async () => `${process.env.CWA_CONTRACT_COMPONENTS ?? `${base}/component/html_contents`}/00000000-0000-4000-8000-000000000000`,
  }))
}
else {
  describe('the CWA API\'s rules, against a real API', () => {
    test.skip('runs when CWA_CONTRACT_API names one, with CWA_CONTRACT_COOKIE an admin\'s cookie', () => {})
  })
}
