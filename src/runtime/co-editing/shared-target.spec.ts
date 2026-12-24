import { afterEach, describe, expect, test } from 'vitest'
import { effectScope, ref } from 'vue'
import { useSharedTarget } from './shared-target'

const LIVE = '/component/html_contents/1'
const DRAFT = '/component/html_contents/1-draft'
const NEW = '/component/new'

const scopes: ReturnType<typeof effectScope>[] = []

afterEach(() => scopes.splice(0).forEach(scope => scope.stop()))

function target(start: string) {
  const iri = ref(start)
  const scope = effectScope()
  scopes.push(scope)
  const shared = scope.run(() => useSharedTarget({ iri: () => iri.value, field: () => 'html', resources: { isNewResource: of => of === NEW } }))!
  return { ...shared, iri }
}

describe('the shared text a field\'s editor co-edits', () => {
  test('is the version the field edits: the draft\'s own, and the live one\'s once the field edits that', () => {
    const shared = target(DRAFT)
    const names = [shared.name.value]
    shared.iri.value = LIVE
    names.push(shared.name.value)

    expect(names).toEqual([`${DRAFT}#html`, `${LIVE}#html`])
  })

  test('is not used for a new resource, which is edited alone, and is for the live version beside a draft', () => {
    expect([target(NEW).alone.value, target(LIVE).alone.value]).toEqual([true, false])
  })
})
