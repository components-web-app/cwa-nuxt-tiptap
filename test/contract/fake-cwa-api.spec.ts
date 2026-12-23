// @vitest-environment node
import { afterAll } from 'vitest'
import { ofetch } from 'ofetch'
import { cwaApiContract } from './cwa-api.contract'
import { createFakeCwaApi } from '../utils/fake-cwa-api'
import { serveFakeCwaApi } from '../utils/fake-cwa-api-http'

const COMPONENTS = '/_api/component/html_contents'

function fake() {
  const core = createFakeCwaApi({ iri: `${COMPONENTS}/1` })
  core.api.add('/_api/component/plain_contents/0', '<p>Plain</p>')
  core.api.roles['user=editor'] = 'user'
  return core
}

const subject = (core: ReturnType<typeof fake>, fetchFor: (cookie: string) => any) => ({
  fetchFor,
  admin: 'user=admin',
  user: 'user=editor',
  components: COMPONENTS,
  plainComponents: '/_api/component/plain_contents',
  pageData: async () => core.api.add(`/_api/page_data/${Math.random().toString(36).slice(2)}`, null as never),
  missing: async () => `${COMPONENTS}/00000000-0000-4000-8000-000000000000`,
  racesNextState: () => {
    core.api.racesNextState = true
  },
})

cwaApiContract('the fake, in process', async () => {
  const core = fake()
  return subject(core, core.fetchFor)
})

const served: (() => Promise<unknown>)[] = []
afterAll(() => Promise.all(served.map(stop => stop())))

cwaApiContract('the fake, over HTTP', async () => {
  const core = fake()
  const { url, stop } = await serveFakeCwaApi(core)
  served.push(stop)
  return subject(core, (cookie: string) => ofetch.create({ baseURL: url, headers: { cookie } }))
})
