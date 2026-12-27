// Reads the secret co-editing needs once, saying as the server starts when it is missing, makes the site's Hocuspocus when the first editor or action needs it and never without that secret, and stops it with the server only if it was made.
import { useRuntimeConfig } from '#imports'
import type { Collaboration } from './collaboration'
import { collaborationSecret, NO_SECRET } from './collaboration-secret'

let secret: { value: string | undefined } | undefined
let made: Promise<Collaboration | undefined> | undefined

export function siteSecret() {
  if (!secret) {
    secret = { value: collaborationSecret(useRuntimeConfig().cwa?.collaborationSecret) }
    secret.value || console.error(`[@cwa/nuxt-tiptap] ${NO_SECRET}`)
  }
  return secret.value
}

async function make() {
  const value = siteSecret()
  if (!value) {
    return undefined
  }
  const { createCollaboration } = await import('./collaboration')
  return createCollaboration(value)
}

export function collaborationServer() {
  made ??= make()
  return made
}

export async function stopCollaboration() {
  await (await made)?.stop()
}
