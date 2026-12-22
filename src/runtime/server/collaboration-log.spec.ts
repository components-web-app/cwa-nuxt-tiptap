import { afterEach, describe, expect, test, vi } from 'vitest'
import { collaborationLogOn, createCollaborationLog } from './collaboration-log'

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

  test.each([true, 1, 'true', '1'])('is on for %j, as Nitro reads NUXT_CWA_COLLABORATION_LOG=true or =1 into true or the number 1', (setting) => {
    expect(collaborationLogOn(setting)).toBe(true)
  })

  test.each([false, 0, '', 'false', undefined])('is off for %j', (setting) => {
    expect(collaborationLogOn(setting)).toBe(false)
  })
})
