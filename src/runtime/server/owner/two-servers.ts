// Warns once when a server with no Redis finds a text's row written by another server, which means the site runs several servers that nothing links.
export function twoServers({ lone, server, warn }: { lone: boolean, server: string, warn: (message: string) => void }) {
  let warned = false
  return {
    seen(row: { server: string }) {
      if (!lone || warned || row.server === server) {
        return
      }
      warned = true
      warn(`Another server (${row.server}) saved this text, but this one has no Redis linking them, so their typing can't meet. Set NUXT_CWA_REDIS_URL on every server.`)
    },
  }
}
