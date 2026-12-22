// Types, for the app-side check only, the Nitro imports of the server files Nuxt's route types reach; the server-side check reads them as Nitro does.
import type { defineWebSocketHandler as webSocketHandler } from 'h3'
import type { defineNitroPlugin as nitroPlugin, useNitroApp as nitroApp } from 'nitropack/runtime'

declare module '#imports' {
  export const defineWebSocketHandler: typeof webSocketHandler
  export const defineNitroPlugin: typeof nitroPlugin
  export const useNitroApp: typeof nitroApp
}
