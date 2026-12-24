// The app-wide double of @cwa/nuxt's beta.2 events, imported as `useCwaEvents` by the playground and the module's types until the module ships it.
import { createCwaEventsDouble } from './cwa-events-double'

export const appEvents = createCwaEventsDouble()
export const useCwaEvents = appEvents.useCwaEvents
