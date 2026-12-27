// Types, for the app-side check only, the Nitro imports of the server files Nuxt's route types reach; the server-side check reads them as Nitro does.
import type { createError as error, defineEventHandler as eventHandler, defineWebSocketHandler as webSocketHandler, getQuery as query, getRequestHeaders as requestHeaders, readBody as body } from 'h3'
import type { defineNitroPlugin as nitroPlugin, useNitroApp as nitroApp } from 'nitropack/runtime'

declare module '#imports' {
  export const defineWebSocketHandler: typeof webSocketHandler
  export const defineEventHandler: typeof eventHandler
  export const getRequestHeaders: typeof requestHeaders
  export const getQuery: typeof query
  export const readBody: typeof body
  export const createError: typeof error
  export const defineNitroPlugin: typeof nitroPlugin
  export const useNitroApp: typeof nitroApp
}
