import { afterEach, describe, expect, test, vi } from 'vitest'
import { effectScope, nextTick, ref } from 'vue'
import { useBehind } from './behind'
import type { RecordsView } from './records'

const LIVE = '/_api/component/html_contents/1'
const DRAFT = '/_api/component/html_contents/2'

const scopes: ReturnType<typeof effectScope>[] = []
afterEach(() => scopes.splice(0).forEach(scope => scope.stop()))

function behindOf(start: RecordsView['draft']) {
  const draft = ref(start)
  const pageDraft = ref<string | undefined>()
  const refresh = vi.fn()
  const scope = effectScope()
  scopes.push(scope)
  const behind = scope.run(() => useBehind({
    draft: () => draft.value,
    published: () => LIVE,
    draftOf: () => pageDraft.value,
    pageHtml: () => '<p>Live</p>',
    holds: iri => iri === pageDraft.value,
    holdsCurrent: () => true,
    saving: () => false,
    refresh,
    failed: () => {},
    recovered: () => {},
  }))!
  return { behind, draft, pageDraft, refresh }
}

describe('a text behind the page', () => {
  test('is behind while the server\'s view names a draft the page no longer holds, and asks for a refresh then', async () => {
    const { behind, refresh } = behindOf({ iri: DRAFT, htmls: ['<p>Deleted draft</p>'] })

    expect([behind.value, refresh.mock.calls.length]).toEqual([true, 1])
  })

  test('is not behind while the page holds the draft the view names, nor once the view names none', async () => {
    const { behind, draft, pageDraft } = behindOf({ iri: DRAFT, htmls: ['<p>Draft</p>'] })
    pageDraft.value = DRAFT
    await nextTick()
    const held = behind.value
    pageDraft.value = undefined
    draft.value = undefined
    await nextTick()

    expect([held, behind.value]).toEqual([false, false])
  })

  test('is not behind when the draft the view names holds what the page shows', () => {
    const { behind } = behindOf({ iri: DRAFT, htmls: ['<p>Live</p>'] })

    expect(behind.value).toBe(false)
  })
})
