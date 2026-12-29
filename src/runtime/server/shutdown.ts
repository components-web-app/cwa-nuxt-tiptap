// Says as the server starts when co-editing's secret is missing or its signing key can't sign, and saves every open text before the server stops.
import { defineNitroPlugin } from '#imports'
import { collaborationSettings, stopCollaboration } from './collaboration-server'

export default defineNitroPlugin((nitro) => {
  import.meta.prerender || collaborationSettings()
  nitro.hooks.hook('close', stopCollaboration)
})
