// Reads the settings co-editing needs once, the secret and the key saves are signed with, saying as the server starts when the secret is missing or the key can't sign, makes the site's Hocuspocus when the first editor or action needs it and never without them, and stops it with the server only if it was made.
import type { KeyObject } from 'node:crypto'
import { useRuntimeConfig } from '#imports'
import type { Collaboration } from './collaboration'
import { collaborationSecret, NO_SECRET } from './collaboration-secret'
import { contributorsKey } from './contributors-key'

interface Settings { secret: string, key?: KeyObject }

let settings: { value: Settings | undefined } | undefined
let made: Promise<Collaboration | undefined> | undefined

export function collaborationSettings() {
  if (!settings) {
    const config = useRuntimeConfig().cwa
    const secret = collaborationSecret(config?.collaborationSecret)
    const signer = contributorsKey(config?.contributorsKey)
    secret || console.error(`[@cwa/nuxt-tiptap] ${NO_SECRET}`)
    'error' in signer && console.error(`[@cwa/nuxt-tiptap] ${signer.error}`)
    settings = { value: secret && !('error' in signer) ? { secret, ...(signer.key && { key: signer.key }) } : undefined }
  }
  return settings.value
}

async function make() {
  const value = collaborationSettings()
  if (!value) {
    return undefined
  }
  const { createCollaboration } = await import('./collaboration')
  return createCollaboration(value.secret, value.key)
}

export function collaborationServer() {
  made ??= make()
  return made
}

export async function stopCollaboration() {
  await (await made)?.stop()
}
