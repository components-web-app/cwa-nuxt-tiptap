// What this package needs from @cwa/nuxt's public API and does without until it exists: each export is one request.
import { getCurrentInstance, toValue, watch } from 'vue'
import type { MaybeRefOrGetter } from 'vue'

// Asks for: CwaResource as a public type.
export interface CwaResource {
  '@id': string
  [key: string]: unknown
}

export interface CwaFieldSaver {
  pending: () => void
  saving: () => void
  saved: (resource?: CwaResource) => void
  failed: (message: string, retry?: () => void) => void
}

// Reaches $cwa as useCwa does, without #imports, because the site's server imports this file too.
// Asks for: useCwaFieldSaver, which shows the field's saved state and makes Publish wait for flush, for a field
// something other than its model saves. Until then only the wait for Publish is kept.
export function useCwaFieldSaver(iri: MaybeRefOrGetter<string | undefined>, _field: string, options: { flush: () => Promise<CwaResource | false>, label?: string }): CwaFieldSaver {
  const $cwa: { resourcesManager: { registerPendingUpdate: (iri: string, flush: () => Promise<void>) => () => void } } = getCurrentInstance()!.appContext.config.globalProperties.$cwa
  const settle = async () => {
    if (await options.flush() === false) {
      throw new Error(`${options.label ?? 'This text'} is not saved yet`)
    }
  }
  watch(() => toValue(iri), (at, _, onCleanup) => {
    at && onCleanup($cwa.resourcesManager.registerPendingUpdate(at, settle))
  }, { immediate: true })
  return { pending() {}, saving() {}, saved() {}, failed() {} }
}

// Asks for: createCwaServerFetch, on the server, calling the API at the address the module resolves as the person whose
// cookie is given. Until then cwaApiUrl gives that address.
export function cwaApiUrl(runtimeConfig: { cwa?: { apiUrl?: string }, public?: { cwa?: { apiUrl?: string } } }) {
  return runtimeConfig.cwa?.apiUrl || runtimeConfig.public!.cwa!.apiUrl!
}
