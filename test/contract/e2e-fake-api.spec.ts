// @vitest-environment node
import { spawn } from 'node:child_process'
import { createServer } from 'node:net'
import type { AddressInfo } from 'node:net'
import { afterAll, beforeAll } from 'vitest'
import { ofetch } from 'ofetch'
import { cwaApiContract } from './cwa-api.contract'

const APP = new URL('../e2e/app/', import.meta.url).pathname
const COMPONENTS = '/_api/component/html_contents'
let url = ''
let api: ReturnType<typeof spawn>

beforeAll(async () => {
  const free = createServer()
  await new Promise<void>(resolve => free.listen(0, '127.0.0.1', resolve))
  const port = (free.address() as AddressInfo).port
  await new Promise(resolve => free.close(resolve))
  url = `http://127.0.0.1:${port}`
  api = spawn('node', ['fake-api.mjs'], { cwd: APP, env: { ...process.env, PORT: String(port) }, stdio: 'ignore' })
  for (let tries = 0; tries < 100 && !(await fetch(`${url}/control`, { method: 'POST', body: '{}' }).then(() => true, () => false)); tries++) {
    await new Promise(resolve => setTimeout(resolve, 100))
  }
}, 30_000)
afterAll(() => {
  api.kill()
})

cwaApiContract('the e2e app\'s fake API', async () => {
  await fetch(`${url}/control`, { method: 'POST', body: JSON.stringify({ reset: { drafts: true }, set: { reword: 'none' } }) })
  return {
    fetchFor: (cookie: string) => ofetch.create({ baseURL: url, headers: { cookie } }),
    admin: 'user=admin',
    user: 'user=visitor',
    components: COMPONENTS,
    missing: async () => `${COMPONENTS}/00000000-0000-4000-8000-000000000000`,
  }
})
