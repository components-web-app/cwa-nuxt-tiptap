import { afterEach, describe, expect, test, vi } from 'vitest'
import { createCollaborationLog } from './collaboration-log'

describe('the collaboration log', () => {
  afterEach(() => vi.restoreAllMocks())

  test('says nothing at all unless it is turned on', () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => {})
    const log = createCollaborationLog({ enabled: false, host: 'pod-a' })
    log('opened', { document: '/_api/component/html_contents/1#html', redis: true })
    log('saved', { document: 'd', version: 4 })
    expect(info).not.toHaveBeenCalled()
  })

  test('once on, writes one line per event with the server\'s name and only the fields given', () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => {})
    const log = createCollaborationLog({ enabled: true, host: 'pod-a' })
    log('refused', { document: '/_api/component/html_contents/1#html', status: 412, then: 'merged and retried' })
    expect(info.mock.calls).toEqual([['[@cwa/nuxt-tiptap] pod-a refused document=/_api/component/html_contents/1#html status=412 then=merged and retried']])
  })
})
