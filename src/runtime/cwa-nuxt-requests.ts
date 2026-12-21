// What this package needs from @cwa/nuxt's public API and does without until it exists: each function is one request.
import { shallowRef } from 'vue'

export type ServerSaveState = 'pending' | 'saved' | 'failed'

// Asks for: useCwaResourceModel(...).reportExternalSave(state: 'pending' | 'saving' | 'saved' | { failed: number }): void
export function reportExternalSave() {
  const state = shallowRef<ServerSaveState>()
  return { state, report: (next: ServerSaveState) => state.value = next }
}

// Asks for: $cwa.resources.waitBeforePublish(iri: string, settle: () => Promise<void>): () => void, public, which Publish
// awaits as it awaits registerPendingUpdate's flushes now: a rejected settle stops the publish.
export function waitBeforePublish($cwa: { resourcesManager: { registerPendingUpdate: (iri: string, flush: () => Promise<void>) => () => void } }, iri: string, settle: () => Promise<void>) {
  return $cwa.resourcesManager.registerPendingUpdate(iri, settle)
}

// Asks for: the module's createApiFetcher() as a public server import, so the server calls the API at the address the
// module resolves, with the person's own cookies passed on each call.
export function cwaApiUrl(runtimeConfig: { cwa?: { apiUrl?: string }, public?: { cwa?: { apiUrl?: string } } }) {
  return runtimeConfig.cwa?.apiUrl || runtimeConfig.public!.cwa!.apiUrl!
}
