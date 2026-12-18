// Keeps the editor out of the prefetch hints on visitors' pages, and marks its chunk for admins only.
import type { NuxtHooks } from '@nuxt/schema'

type Manifest = Parameters<NuxtHooks['build:manifest']>[0]

export function keepEditorFromVisitors(manifest: Manifest, editorId: string) {
  for (const [id, chunk] of Object.entries(manifest)) {
    if (id === editorId) {
      Object.assign(chunk, { adminOnly: true })
    }
    chunk.dynamicImports = chunk.dynamicImports?.filter(imported => imported !== editorId)
  }
}
