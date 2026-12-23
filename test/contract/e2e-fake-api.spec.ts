// @vitest-environment node
import { spawn } from 'node:child_process'
import { createServer } from 'node:net'
import type { AddressInfo } from 'node:net'
import { afterAll, beforeAll, describe, expect, test } from 'vitest'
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
    fetchFor: (cookie: string) => ofetch.create({ baseURL: url, headers: { cookie } }) as never,
    admin: 'user=admin',
    user: 'user=visitor',
    components: COMPONENTS,
    missing: async () => `${COMPONENTS}/00000000-0000-4000-8000-000000000000`,
  }
})

describe('the e2e app\'s fake API, beyond the contract', () => {
  const control = (body: object) => fetch(`${url}/control`, { method: 'POST', body: JSON.stringify(body) }).then(response => response.json())
  const as = (user: string) => ofetch.create({ baseURL: url, headers: { cookie: `user=${user}` }, ignoreResponseError: true, retry: 0 })
  const status = (request: Promise<unknown>) => request.then(() => 200, (error: { status?: number }) => error.status ?? 0)

  test('each text has a draft of its own, and a publish or delete of one leaves the others', async () => {
    await control({ reset: { drafts: true, texts: { 2: '<p>Two</p>' } } })
    await as('admin')(`${COMPONENTS}/1`, { method: 'PATCH', body: { html: '<p>One drafted</p>' } })
    const two = await as('admin')(`${COMPONENTS}/2`, { method: 'PATCH', body: { html: '<p>Two drafted</p>' } })
    await as('admin')(two['@id'], { method: 'DELETE', headers: { 'if-match': `"${two._metadata.version}"` } })

    const { texts, log } = await control({})
    expect([texts[1].draft?.html, texts[2], log.filter((line: string) => line.startsWith('DELETE'))]).toEqual(['<p>One drafted</p>', { live: { html: '<p>Two</p>', v: 1 } }, ['DELETE html 204 admin']])
  })

  test('a draft deleted through the control is 404 at its IRI, and the published version is as it was', async () => {
    await control({ reset: { drafts: true, live: { html: '<p>Live</p>' } } })
    const draft = await as('admin')(`${COMPONENTS}/1`, { method: 'PATCH', body: { html: '<p>Draft</p>' } })
    await control({ deleteDraft: true })

    expect([await status(ofetch(draft['@id'], { baseURL: url, headers: { cookie: 'user=admin' }, retry: 0 })), (await as('admin')(`${COMPONENTS}/1`)).html]).toEqual([404, '<p>Live</p>'])
  })

  test('a publish through the draft\'s IRI is logged as a publish, not a save', async () => {
    await control({ reset: { drafts: true } })
    const draft = await as('admin')(`${COMPONENTS}/1`, { method: 'PATCH', body: { html: '<p>Draft</p>' } })
    await as('admin')(draft['@id'], { method: 'PATCH', body: { publishedAt: 'now' }, headers: { 'if-match': `"${draft._metadata.version}"` } })

    const { log, published, live, draft: left } = await control({})
    expect([log, published, live.html, left]).toEqual([['PATCH html 200 admin undefined', 'PUBLISH html 200 admin'], 1, '<p>Draft</p>', undefined])
  })

  test.each([[500, 500], ['down', 0]] as const)('an API asked to fail with %s answers so for that time only', async (mode, answered) => {
    await control({ reset: {}, fail: { mode, ms: 300 } })
    const during = await status(ofetch(`${COMPONENTS}/1`, { baseURL: url, retry: 0 }))
    await expect.poll(async () => (await control({})).failing).toBe(false)

    expect([during, await status(ofetch(`${COMPONENTS}/1`, { baseURL: url, retry: 0 }))]).toEqual([answered, 200])
  })

  test('an API asked to hang answers nothing until its time is up, then drops the request', async () => {
    await control({ reset: {}, fail: { mode: 'hang', ms: 300 } })
    const asked = Date.now()
    const during = await status(ofetch(`${COMPONENTS}/1`, { baseURL: url, retry: 0 }))

    expect([during, Date.now() - asked >= 250]).toEqual([0, true])
  })
})
