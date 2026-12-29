import { afterEach, describe, expect, test, vi } from 'vitest'
import { computed, markRaw, nextTick, reactive, ref } from 'vue'
import { mockNuxtImport } from '@nuxt/test-utils/runtime'
import type { useCwaResourceModel } from '#imports'
import { useCwaHtmlField } from './useCwaHtmlField'

const LIVE = '/component/html_contents/1'
const DRAFT = '/component/html_contents/1-draft'

const cwa = vi.hoisted(() => ({ current: undefined as unknown }))
const resourceModel = vi.hoisted(() => vi.fn())
let readOnly = ref(false)
let html = ref<string | null>('<p>Now</p>')

mockNuxtImport('useCwa', () => () => cwa.current)
mockNuxtImport<typeof useCwaResourceModel>('useCwaResourceModel', () => resourceModel.mockImplementation(() => ({ model: html, readOnly })))

function selected({ iri, current, forced, editing = true }: { iri: string, current?: string, forced?: boolean, editing?: boolean }) {
  const admin = { isEditing: editing, resourceStackManager: { currentStackItem: ref(), currentIri: ref(current), forcePublishedVersion: ref(forced), redrawFocus: vi.fn() } }
  cwa.current = { admin, resources: { findPublishedComponentIri: (at: string) => computed(() => ({ [DRAFT]: LIVE, [LIVE]: LIVE } as Record<string, string>)[at]) } }
  return useCwaHtmlField(ref(iri)).disableEditor.value
}

afterEach(() => {
  readOnly = ref(false)
  html = ref<string | null>('<p>Now</p>')
})

describe('useCwaHtmlField: when the reference editor can be typed into (#606)', () => {
  test('a draft and its live version are one component while the selection catches up', () => {
    expect([selected({ iri: LIVE, current: DRAFT }), selected({ iri: DRAFT, current: LIVE })]).toEqual([false, false])
  })

  test('the draft stays read-only while the admin has chosen to edit the published version', () => {
    expect([selected({ iri: DRAFT, current: LIVE, forced: true }), selected({ iri: LIVE, current: LIVE, forced: true })]).toEqual([true, false])
  })

  test('stays editable when the selected draft is permanently deleted and the selection follows to its live version', async () => {
    const known = reactive<Record<string, string>>({ [DRAFT]: LIVE, [LIVE]: LIVE })
    const [iri, current, forced] = [ref(DRAFT), ref<string | undefined>(DRAFT), ref<boolean | undefined>(false)]
    const admin = { isEditing: true, resourceStackManager: { currentStackItem: ref(), currentIri: current, forcePublishedVersion: forced, redrawFocus: vi.fn() } }
    cwa.current = { admin, resources: { findPublishedComponentIri: (at: string) => computed(() => known[at]) } }
    const { disableEditor } = useCwaHtmlField(iri)
    const seen = [disableEditor.value]

    delete known[DRAFT]
    seen.push(disableEditor.value)
    iri.value = LIVE
    seen.push(disableEditor.value)
    current.value = LIVE
    forced.value = undefined
    await nextTick()
    seen.push(disableEditor.value)

    expect(seen).toEqual([false, false, false, false])
  })

  test('stays editable when the selected draft is published while the admin edits the draft, though the selection then names no version until the next draft', async () => {
    const known = reactive<Record<string, string>>({ [DRAFT]: LIVE, [LIVE]: LIVE })
    const drafts = reactive<Record<string, string>>({ [DRAFT]: DRAFT, [LIVE]: DRAFT })
    const [iri, item] = [ref(DRAFT), ref({ iri: DRAFT })]
    const draftOfItem = computed(() => drafts[item.value.iri])
    const admin = { isEditing: true, resourceStackManager: { currentStackItem: item, currentIri: draftOfItem, forcePublishedVersion: ref(false), redrawFocus: vi.fn() } }
    cwa.current = { admin, resources: { findPublishedComponentIri: (at: string) => computed(() => known[at]) } }
    const { disableEditor } = useCwaHtmlField(iri)
    const seen = [disableEditor.value]

    delete known[DRAFT]
    delete drafts[DRAFT]
    delete drafts[LIVE]
    item.value = { iri: LIVE }
    iri.value = LIVE
    await nextTick()
    seen.push(disableEditor.value)

    expect([seen, admin.resourceStackManager.currentIri.value]).toEqual([[false, false], undefined])
  })

  test('another component, nothing selected or edit mode off keeps it read-only', () => {
    expect([
      selected({ iri: LIVE, current: '/component/html_contents/2' }),
      selected({ iri: LIVE }),
      selected({ iri: LIVE, current: LIVE, editing: false }),
    ]).toEqual([true, true, true])
  })
})

describe('useCwaHtmlField: the field it edits', () => {
  test.each([[undefined, 'html'], ['intro', 'intro']])('given %s, edits %s', (field, edited) => {
    cwa.current = { admin: { isEditing: false, resourceStackManager: { currentStackItem: ref(), currentIri: ref(), forcePublishedVersion: ref(), redrawFocus: vi.fn() } }, resources: { findPublishedComponentIri: () => ref() } }
    const iri = ref(LIVE)
    resourceModel.mockClear()

    useCwaHtmlField(iri, field)

    expect(resourceModel.mock.calls).toEqual([[iri, edited]])
  })
})

describe('useCwaHtmlField: when the editor is ready', () => {
  test('leaving edit mode makes it not ready again, so the HTML stays on screen the next time', async () => {
    const admin = reactive({ isEditing: true, resourceStackManager: markRaw({ currentStackItem: ref(), currentIri: ref(), forcePublishedVersion: ref(), redrawFocus: vi.fn() }) })
    cwa.current = { admin, resources: { findPublishedComponentIri: () => ref() } }
    const { editorReady } = useCwaHtmlField(ref(LIVE))
    editorReady.value = true

    admin.isEditing = false
    await nextTick()

    expect(editorReady.value).toBe(false)
  })
})

describe('useCwaHtmlField: earlier versions', () => {
  function field() {
    cwa.current = { admin: { isEditing: true, resourceStackManager: { currentStackItem: ref(), currentIri: ref(LIVE), forcePublishedVersion: ref(), redrawFocus: vi.fn() } }, resources: { findPublishedComponentIri: () => ref(LIVE) } }
    return useCwaHtmlField(ref(LIVE))
  }

  async function step(text: string, viewing: boolean) {
    html.value = text
    readOnly.value = viewing
    await nextTick()
  }

  test('nothing can be typed while one is viewed', async () => {
    const { disableEditor } = field()
    await step('<p>Old</p>', true)
    expect(disableEditor.value).toBe(true)

    await step('<p>Now</p>', false)
    expect(disableEditor.value).toBe(false)
  })
})
