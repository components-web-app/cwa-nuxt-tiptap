// Keeps the editor and the action runner out of the prefetch hints on visitors' pages, and marks their chunks for admins only.
import type { NuxtHooks } from '@nuxt/schema'

type Manifest = Parameters<NuxtHooks['build:manifest']>[0]

export function keepEditorFromVisitors(manifest: Manifest, adminIds: string[]) {
  for (const [id, chunk] of Object.entries(manifest)) {
    if (adminIds.includes(id)) {
      Object.assign(chunk, { adminOnly: true })
    }
    chunk.dynamicImports = chunk.dynamicImports?.filter(imported => !adminIds.includes(imported))
  }
}
