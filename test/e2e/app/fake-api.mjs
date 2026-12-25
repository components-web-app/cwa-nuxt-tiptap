// Starts the e2e app's CWA API, written in TypeScript over the one fake core.
import { createJiti } from 'jiti'

await createJiti(import.meta.url).import('./fake-api-server.ts')
