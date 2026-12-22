// Warns a site built for hosting that runs no long-running server, where co-editing can never connect.
const LONG_RUNNING = new Set(['node', 'node-server', 'node-cluster', 'node-listener', 'nitro-dev', 'nitro-prerender', 'bun', 'deno-server', 'deno-server-legacy', 'alwaysdata', 'cleavr', 'digital-ocean', 'flight-control', 'heroku', 'iis-node', 'koyeb', 'platform-sh', 'render-com', 'zerops'])

export function hostingWarning(preset: string) {
  if (!LONG_RUNNING.has(preset)) {
    return `The \`${preset}\` preset may not run a server that stays up, and co-editing needs a long-running Node server holding each admin's WebSocket: admins could not edit texts together. Build with a server preset such as \`node-server\`.`
  }
}
