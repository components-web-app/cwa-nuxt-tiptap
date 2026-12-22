import { expect, test } from 'vitest'
import { hostingWarning } from './hosting'

test.each(['node-server', 'node-cluster', 'node-listener', 'nitro-dev', 'bun', 'deno-server', 'heroku', 'render-com', 'iis-node'])('a %s build runs a server that keeps co-editing connections open, so it gives no warning', (preset) => {
  expect(hostingWarning(preset)).toBeUndefined()
})

test.each(['vercel', 'vercel-edge', 'netlify', 'netlify-edge', 'aws-lambda', 'aws-amplify', 'azure-functions', 'cloudflare-pages', 'cloudflare-module', 'firebase', 'deno-deploy', 'static', 'github-pages'])('a %s build is warned that co-editing needs a long-running Node server', (preset) => {
  expect(hostingWarning(preset)).toContain('co-editing needs a long-running Node server')
  expect(hostingWarning(preset)).toContain(`\`${preset}\``)
})
