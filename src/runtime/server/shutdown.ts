// Saves every open text before the server stops.
import { defineNitroPlugin } from '#imports'
import { stopCollaboration } from './collaboration-server'

export default defineNitroPlugin((nitro) => {
  nitro.hooks.hook('close', stopCollaboration)
})
