import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import { computed, nextTick, reactive, ref } from 'vue'
import { mockNuxtImport } from '@nuxt/test-utils/runtime'
import type { useCwaResourceModel } from '#imports'
import CwaHtmlField from './CwaHtmlField.vue'

const IRI = '/component/html_contents/1'
const state = vi.hoisted(() => ({ cwa: undefined as any, models: [] as unknown[][], model: {} as any }))

mockNuxtImport('useCwa', () => () => state.cwa)
mockNuxtImport<typeof useCwaResourceModel>('useCwaResourceModel', () => (...args: unknown[]) => {
  state.models.push(args)
  return state.model
})
vi.mock('./editor', async () => {
  const { defineComponent, h } = await import('vue')
  return {
    HtmlEditor: defineComponent({
      name: 'StandInEditor',
      props: ['model', 'iri', 'field', 'disabled', 'editorClasses'],
      emits: ['ready'],
      setup: props => () => h('textarea', { class: props.editorClasses }),
    }),
  }
})

beforeEach(() => {
  state.model = { model: ref(), readOnly: ref(false) }
})

function show({ editing, data = { html: '<p>Hello</p>' }, ...options }: { editing: boolean, data?: Record<string, string>, props?: Record<string, unknown>, provide?: Record<string, unknown> }) {
  const admin = { isEditing: editing, resourceStackManager: { currentStackItem: ref(), currentIri: ref(IRI), forcePublishedVersion: ref(), redrawFocus: vi.fn() } }
  state.cwa = { admin, resources: { getResource: () => computed(() => ({ data })), findPublishedComponentIri: () => ref() } }
  const wrapper = mount(CwaHtmlField, { props: { iri: IRI, ...options.props }, global: { provide: options.provide, mocks: { $cwa: state.cwa } } })
  return { wrapper, editor: () => wrapper.findComponent({ name: 'StandInEditor' }) }
}

afterEach(() => {
  state.models = []
})

describe('CwaHtmlField', () => {
  test('a visitor gets the HTML and no editor', () => {
    const { wrapper, editor } = show({ editing: false, props: { proseClass: 'prose' } })

    expect(wrapper.get('div.prose').element.innerHTML).toBe('<p>Hello</p>')
    expect(editor().exists()).toBe(false)
  })

  test('in edit mode the HTML stays until the editor is ready, and both change in one render', async () => {
    const { wrapper, editor } = show({ editing: true, props: { proseClass: 'prose' } })
    expect([wrapper.find('div.prose').exists(), editor().attributes('hidden')]).toEqual([true, ''])

    editor().vm.$emit('ready')
    await nextTick()

    expect([wrapper.find('div.prose').exists(), editor().attributes('hidden')]).toEqual([false, undefined])
  })

  test('shows and edits the field it is given', () => {
    const { wrapper, editor } = show({ editing: true, data: { html: '<p>Not this</p>', intro: '<p>Intro</p>' }, props: { field: 'intro' } })

    expect(wrapper.find('p').text()).toBe('Intro')
    expect(editor().props('field')).toBe('intro')
    expect(state.models.map(([, field]) => field)).toEqual(['intro'])
  })

  test('a page template\'s transformHtml changes what is shown, and the editor still gets the stored field', () => {
    const { wrapper, editor } = show({ editing: true, provide: { transformHtml: (html?: string) => `${html}<p>Added</p>` } })

    expect(wrapper.findAll('p').map(p => p.text())).toEqual(['Hello', 'Added'])
    expect(editor().props('model').model).toBe(state.model.model)
  })

  test('gives transformHtml an empty string for an empty field', () => {
    const { wrapper } = show({ editing: false, data: {}, provide: { transformHtml: (html: string) => html.replace('', '<p>Nothing yet</p>') } })

    expect(wrapper.find('p').text()).toBe('Nothing yet')
  })

  test('passes the prose class and any other attribute to the editor', () => {
    const { editor } = show({ editing: true, props: { 'proseClass': 'prose', 'data-mine': 'yes' } })

    expect([editor().props('editorClasses'), editor().attributes('data-mine')]).toEqual(['prose', 'yes'])
  })

  test('while an earlier version is viewed there is no editor, only that version\'s HTML, and back on the current one the HTML stays until the new editor is ready', async () => {
    const data = reactive({ html: '<p>Hello</p>' })
    const { wrapper, editor } = show({ editing: true, data })
    editor().vm.$emit('ready')
    await nextTick()

    data.html = '<p>Old</p>'
    state.model.readOnly.value = true
    await nextTick()
    expect([wrapper.find('p').text(), editor().exists()]).toEqual(['Old', false])

    data.html = '<p>Hello</p>'
    state.model.readOnly.value = false
    await nextTick()
    expect([wrapper.find('p').text(), editor().attributes('hidden')]).toEqual(['Hello', ''])

    editor().vm.$emit('ready')
    await nextTick()
    expect(wrapper.find('p').exists()).toBe(false)
  })
})
