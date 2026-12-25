// Puts each publish, delete and restore through the owners of the texts it changes, loading that code only once an admin's action runs.
import { CWA_PRIORITY, defineNuxtPlugin, useCwa, useRuntimeConfig } from '#imports'
import { wrapActions } from './actions'
import type { Action } from './wrap'

export default defineNuxtPlugin({
  name: 'cwa-tiptap-actions',
  dependsOn: ['cwa-plugin'],
  setup() {
    const $cwa = useCwa()
    const baseURL = useRuntimeConfig().app.baseURL
    const published = (iri: string) => $cwa.resources.findPublishedComponentIri(iri).value ?? undefined
    let wrapped: Promise<(action: Action, next: () => Promise<unknown>) => Promise<unknown>> | undefined
    wrapActions($cwa.events as never, CWA_PRIORITY.INNERMOST, async (action: never, next) => {
      wrapped ??= import('./wrap').then(({ wrapperFor }) => wrapperFor(published, baseURL))
      return (await wrapped)(action, next)
    })
  },
})
