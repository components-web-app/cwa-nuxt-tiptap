import { describe, expect, test } from 'vitest'
import type { $Fetch } from 'ofetch'
import { createFieldApi, SERVER_CLIENT_ID } from './api'

function recording() {
  const calls: { cookie: string, path: string, options: Record<string, any> }[] = []
  const fetchFor = (cookie: string) => (async (path: string, options: Record<string, any> = {}) => {
    calls.push({ cookie, path, options })
    return { member: [{ '@id': '/_api/_/collaboration_states/1' }] }
  }) as unknown as $Fetch
  return { calls, api: createFieldApi(fetchFor) }
}

describe('the server\'s calls to the API', () => {
  test('are made with the fetch for the person\'s own cookie, naming the server as the writer', async () => {
    const { calls, api } = recording()
    await api.write('user=admin', '/_api/component/html_contents/1', 4, { html: '<p>Hi</p>' })

    expect(calls).toEqual([{ cookie: 'user=admin', path: '/_api/component/html_contents/1', options: { method: 'PATCH', headers: { 'content-type': 'application/merge-patch+json', 'if-match': '"4"', 'x-cwa-client-id': SERVER_CLIENT_ID }, body: { html: '<p>Hi</p>' }, retry: 0, timeout: 20_000 } }])
  })

  test('ask for a page data\'s state as page data, and a component\'s as a component', async () => {
    const { calls, api } = recording()
    await api.state('user=admin', '/_api/page_data/1', 'title')
    await api.state('user=admin', '/_api/component/html_contents/1', 'html')

    expect(calls.map(call => [call.path, call.options.query])).toEqual([['/_/collaboration_states', { pageData: '/_api/page_data/1', field: 'title' }], ['/_/collaboration_states', { component: '/_api/component/html_contents/1', field: 'html' }]])
  })
})
