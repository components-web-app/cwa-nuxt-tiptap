// Saves every open text before the server stops.
import { defineNitroPlugin } from 'nitropack/runtime'
import { collaboration } from './collaboration'

export default defineNitroPlugin((nitro) => {
  nitro.hooks.hook('close', () => collaboration.destroy())
})
