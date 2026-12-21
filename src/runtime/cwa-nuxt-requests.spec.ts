// @vitest-environment nuxt
import { describe, expect, test, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import { defineComponent, h, ref } from 'vue'
import { useCwaFieldSaver } from './cwa-nuxt-requests'

function saverFor(iri: () => string | undefined, flush: () => Promise<false | { '@id': string }>) {
  const unregistered: string[] = []
  const registerPendingUpdate = vi.fn((at: string, _settle: () => Promise<void>) => () => unregistered.push(at))
  const wrapper = mount(defineComponent({ setup: () => {
    useCwaFieldSaver(iri, 'html', { flush, label: 'Content' })
    return () => h('div')
  } }), { global: { config: { globalProperties: { $cwa: { resourcesManager: { registerPendingUpdate } } } } } })
  return { wrapper, registerPendingUpdate, unregistered, settle: () => registerPendingUpdate.mock.calls.at(-1)![1]() }
}

describe('useCwaFieldSaver until @cwa/nuxt has it', () => {
  test('Publish waits for flush, and a flush that cannot save stops it', async () => {
    let answer: false | { '@id': string } = { '@id': '/a' }
    const { settle } = saverFor(() => '/a', async () => answer)

    await expect(settle()).resolves.toBeUndefined()
    answer = false
    await expect(settle()).rejects.toThrow('Content is not saved yet')
  })

  test('waits under the IRI it is given, moves when that changes, names none when there is none, and stops on unmount', async () => {
    const iri = ref<string | undefined>('/a')
    const { wrapper, registerPendingUpdate, unregistered } = saverFor(() => iri.value, async () => false)

    iri.value = '/a-draft'
    await wrapper.vm.$nextTick()
    iri.value = undefined
    await wrapper.vm.$nextTick()
    wrapper.unmount()

    expect([registerPendingUpdate.mock.calls.map(([at]) => at), unregistered]).toEqual([['/a', '/a-draft'], ['/a', '/a-draft']])
  })
})
