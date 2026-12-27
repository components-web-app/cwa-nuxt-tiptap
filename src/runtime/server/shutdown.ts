// Says as the server starts when co-editing's secret is missing, and saves every open text before the server stops.
import { defineNitroPlugin } from '#imports'
import { siteSecret, stopCollaboration } from './collaboration-server'

export default defineNitroPlugin((nitro) => {
  import.meta.prerender || siteSecret()
  nitro.hooks.hook('close', stopCollaboration)
})
