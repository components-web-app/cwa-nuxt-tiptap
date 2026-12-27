// @vitest-environment node
import { afterAll, describe, expect, test } from 'vitest'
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
  me: '/_api/me',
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

describe('the fake, beyond the contract', () => {
  const MERGE = { 'content-type': 'application/merge-patch+json' }

  test('each request records whether it was sent as background', async () => {
    const core = fake()
    await core.fetchFor('user=admin')(`${COMPONENTS}/1`, { headers: { 'X-CWA-Background': '1' } })
    await core.fetchFor('user=admin')(`${COMPONENTS}/1`, { headers: { 'if-none-match': '"1"' } })

    expect(core.api.requests.map(({ background }) => background)).toEqual([true, false])
  })

  test('a state seeded with no forVersion is for its resource\'s current version', () => {
    const core = createFakeCwaApi({ live: { html: '<p>Start</p>', version: 3 }, state: { state: 'AQID', htmlHash: 'abc', version: 1 } })

    expect(core.api.state?.forVersion).toBe(3)
  })

  test('a state patch with no forVersion, of a row that holds none, is 422 at forVersion and changes nothing', async () => {
    const core = createFakeCwaApi({ state: { state: 'AQID', htmlHash: 'abc', version: 1, forVersion: null } })

    const refused = await core.fetchFor('user=admin')(core.api.state!.iri, { method: 'PATCH', headers: { ...MERGE, 'if-match': '"1"' }, body: { state: 'BBBB' } }).then(() => undefined, (error: { statusCode: number, data: { violations: { propertyPath: string }[] } }) => error)

    expect([refused?.statusCode, refused?.data.violations[0]!.propertyPath, core.api.state?.state]).toEqual([422, 'forVersion', 'AQID'])
  })

  test('a page data patch with a state saves both, the state for the version the write leaves', async () => {
    const core = fake()
    const pageData = core.api.add('/_api/page_data/1', '<p>Before</p>')

    await core.fetchFor('user=admin')(pageData, { method: 'PATCH', headers: MERGE, body: { html: '<p>After</p>', collaborationStates: { html: { state: 'AQID', htmlHash: 'after' } } } })

    const stored = core.api.stateOf(pageData)
    expect([stored?.owner, stored?.of, stored?.forVersion]).toEqual(['pageData', pageData, 2])
  })

  test('the first edit of a published version past version 1 stores the new draft\'s state for version 1', async () => {
    const core = createFakeCwaApi({ live: { html: '<p>Start</p>', version: 3 } })

    await core.fetchFor('user=admin')(`${COMPONENTS}/1`, { method: 'PATCH', headers: { ...MERGE, 'if-match': '"3"' }, body: { html: '<p>Draft</p>', collaborationStates: { html: { state: 'AQID', htmlHash: 'draft' } } } })

    expect([core.api.draftState?.forVersion, core.api.state]).toEqual([1, undefined])
  })

  test('the draft\'s own state is read and seeded apart from the published version\'s', () => {
    const core = createFakeCwaApi({ draft: { iri: `${COMPONENTS}/1-draft`, html: '<p>Draft</p>', version: 2 } })

    core.api.draftState = { state: 'DRAFT', htmlHash: 'draft', version: 1 }

    expect([core.api.state, core.api.draftState?.of, core.api.draftState?.forVersion]).toEqual([undefined, `${COMPONENTS}/1-draft`, 2])
  })

  test('over HTTP, an item and a 412 carry the item\'s version as its ETag', async () => {
    const core = fake()
    const { url, stop } = await serveFakeCwaApi(core)
    served.push(stop)
    const read = await fetch(`${url}${COMPONENTS}/1`, { headers: { cookie: 'user=admin' } })
    const refused = await fetch(`${url}${COMPONENTS}/1`, { method: 'PATCH', headers: { 'cookie': 'user=admin', 'if-match': '"9"', ...MERGE }, body: JSON.stringify({ html: '<p>Mine</p>' }) })

    expect([read.headers.get('etag'), refused.status, refused.headers.get('etag')]).toEqual(['"1"', 412, '"1"'])
  })
})
