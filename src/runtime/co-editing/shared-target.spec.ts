import { afterEach, describe, expect, test } from 'vitest'
import { computed, effectScope, nextTick, ref } from 'vue'
import { useSharedTarget } from './shared-target'

const LIVE = '/component/html_contents/1'
const DRAFT = '/component/html_contents/1-draft'
const NEW = '/component/new'

const scopes: ReturnType<typeof effectScope>[] = []

afterEach(() => scopes.splice(0).forEach(scope => scope.stop()))

function target(iri: string, at: { live?: string, draft?: string, forced?: boolean } = {}) {
  const live = ref(at.live)
  const draft = ref(at.draft)
  const forced = ref(at.forced ?? false)
  const scope = effectScope()
  scopes.push(scope)
  const shared = scope.run(() => useSharedTarget({
    iri: () => iri,
    field: () => 'html',
    forcedLive: () => forced.value,
    resources: {
      isNewResource: of => of === NEW,
      findPublishedComponentIri: () => computed(() => live.value),
      findDraftComponentIri: () => computed(() => draft.value),
    },
  }))!
  return { ...shared, live, draft, forced }
}

describe('the shared text a field\'s editor co-edits', () => {
  test('is named after the live address, and keeps the last one known when the lookup clears', () => {
    const shared = target(DRAFT, { live: LIVE })
    const names = [shared.name.value]
    shared.live.value = '/component/html_contents/2'
    names.push(shared.name.value)
    shared.live.value = undefined
    names.push(shared.name.value, target(DRAFT).name.value)

    expect(names).toEqual([`${LIVE}#html`, '/component/html_contents/2#html', '/component/html_contents/2#html', `${DRAFT}#html`])
  })

  test('is not used for a new resource, which is edited alone', () => {
    expect([target(NEW).alone.value, target(LIVE).alone.value]).toEqual([true, false])
  })

  test('is not used for the live version of a drafted component from the moment the admin chooses it, but is again once its drafts change while it stays chosen', async () => {
    const chosenOnLoad = target(LIVE, { draft: DRAFT, forced: true })
    const shared = target(LIVE, { draft: DRAFT })
    const alone = [chosenOnLoad.alone.value, shared.alone.value]
    shared.forced.value = true
    await nextTick()
    alone.push(shared.alone.value)
    shared.draft.value = undefined
    await nextTick()
    shared.draft.value = DRAFT
    await nextTick()
    alone.push(shared.alone.value)

    expect(alone).toEqual([true, false, true, false])
  })

  test('is used for the live version when the admin chooses it and there is no draft, or the draft found is the live version itself', async () => {
    const none = target(LIVE)
    const itself = target(LIVE, { draft: LIVE })
    none.forced.value = true
    itself.forced.value = true
    await nextTick()

    expect([none.alone.value, itself.alone.value]).toEqual([false, false])
  })
})
