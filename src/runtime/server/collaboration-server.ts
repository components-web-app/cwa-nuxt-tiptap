// Makes the site's Hocuspocus when the first editor or action needs it, never without the secret co-editing needs, and stops it with the server only if it was made.
import { useRuntimeConfig } from '#imports'
import type { Collaboration } from './collaboration'
import { collaborationSecret, NO_SECRET } from './collaboration-secret'

let made: Promise<Collaboration | undefined> | undefined

async function make() {
  const secret = collaborationSecret(useRuntimeConfig().cwa?.collaborationSecret)
  if (!secret) {
    console.error(`[@cwa/nuxt-tiptap] ${NO_SECRET}`)
    return undefined
  }
  const { createCollaboration } = await import('./collaboration')
  return createCollaboration(secret)
}

export function collaborationServer() {
  made ??= make()
  return made
}

export async function stopCollaboration() {
  await (await made)?.stop()
}
