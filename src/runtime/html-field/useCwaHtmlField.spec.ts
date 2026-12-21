// @vitest-environment nuxt
import { afterEach, describe, expect, test, vi } from 'vitest'
import { computed, markRaw, nextTick, reactive, ref } from 'vue'
import { mockNuxtImport } from '@nuxt/test-utils/runtime'
import { useCwaHtmlField } from './useCwaHtmlField'

const LIVE = '/component/html_contents/1'
const DRAFT = '/component/html_contents/1-draft'

const cwa = vi.hoisted(() => ({ current: undefined as unknown }))
const resourceModel = vi.hoisted(() => vi.fn())
let readOnly = ref(false)
let html = ref<string | null>('<p>Now</p>')

mockNuxtImport('useCwa', () => () => cwa.current)
mockNuxtImport('useCwaResourceModel', () => resourceModel.mockImplementation(() => ({ model: html, readOnly })))

function selected({ iri, current, forced, editing = true }: { iri: string, current?: string, forced?: boolean, editing?: boolean }) {
  const admin = { isEditing: editing, resourceStackManager: { currentIri: ref(current), forcePublishedVersion: ref(forced), redrawFocus: vi.fn() } }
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
    cwa.current = { admin: { isEditing: false, resourceStackManager: { currentIri: ref(), forcePublishedVersion: ref(), redrawFocus: vi.fn() } }, resources: { findPublishedComponentIri: () => ref() } }
    const iri = ref(LIVE)
    resourceModel.mockClear()

    useCwaHtmlField(iri, field)

    expect(resourceModel.mock.calls).toEqual([[iri, edited]])
  })
})

describe('useCwaHtmlField: when the editor is ready', () => {
  test('leaving edit mode makes it not ready again, so the HTML stays on screen the next time', async () => {
    const admin = reactive({ isEditing: true, resourceStackManager: markRaw({ currentIri: ref(), forcePublishedVersion: ref(), redrawFocus: vi.fn() }) })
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
    cwa.current = { admin: { isEditing: true, resourceStackManager: { currentIri: ref(LIVE), forcePublishedVersion: ref(), redrawFocus: vi.fn() } }, resources: { findPublishedComponentIri: () => ref(LIVE) } }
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

  test('the version on the page when viewing ends with that text is a restored one, though older text is saved over it a moment later, until the text changes much later', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const { resourceModel: { restored } } = field()
    await step('<p>Older</p>', true)
    await step('<p>Old</p>', true)
    expect(restored.value).toBeUndefined()

    await step('<p>Old</p>', false)
    expect(restored.value).toEqual({ html: '<p>Old</p>', at: expect.any(Number) })

    await step('<p>Now</p>', false)
    expect(restored.value?.html).toBe('<p>Old</p>')

    vi.setSystemTime(Date.now() + 10_000)
    await step('<p>Old, edited</p>', false)
    vi.useRealTimers()
    expect(restored.value).toBeUndefined()
  })

  test('a restored version is still known when its new draft replaces the live text a moment later', async () => {
    const { resourceModel: { restored } } = field()
    await step('<p>Old</p>', true)
    await step('<p>Now</p>', false)

    await step('<p>Old</p>', false)

    expect(restored.value).toEqual({ html: '<p>Old</p>', at: expect.any(Number) })
  })

  test('typing a viewed version\'s text back later is not a restore', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const { resourceModel: { restored } } = field()
    await step('<p>Old</p>', true)
    await step('<p>Now</p>', false)
    vi.setSystemTime(Date.now() + 2000)

    await step('<p>Old</p>', false)
    vi.useRealTimers()

    expect(restored.value).toBeUndefined()
  })

  test.each([
    ['the text it had before', '<p>Old</p>', '<p>Now</p>'],
    ['text someone saved meanwhile', '<p>Old</p>', '<p>Saved meanwhile</p>'],
    ['text that never differed', '<p>Now</p>', '<p>Now</p>'],
  ])('going back to %s is not a restore', async (_, viewed, back) => {
    const { resourceModel: { restored } } = field()
    await step(viewed, true)

    await step(back, false)

    expect(restored.value).toBeUndefined()
  })
})
