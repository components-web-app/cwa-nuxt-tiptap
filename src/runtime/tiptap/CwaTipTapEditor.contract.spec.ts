import { afterEach, describe, expect, onTestFinished, test, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import type { VueWrapper } from '@vue/test-utils'
import { defineComponent, h, nextTick, ref, toRef } from 'vue'
import type { Editor } from '@tiptap/core'
import { mockNuxtImport } from '@nuxt/test-utils/runtime'
import type { useCwaFieldSaver, useCwaRealtime } from '#imports'
import { useCwa, useCwaResourceModel } from '#imports'
import { findFailedFieldSaver } from '#cwa/resources/field-savers'
import CwaTipTapEditor from './CwaTipTapEditor.vue'
import { FLUSH_MS } from '../co-editing/server-saves'
import { answerFlush, fakeRelay as server } from '../../../test/utils/fake-relay'
import type { FakeProvider } from '../../../test/utils/fake-relay'
import { createTexts } from '../server/text/text'

vi.mock('#build/cwa-tiptap-config', () => ({ default: [] }))
vi.mock('@hocuspocus/provider', async () => (await import('../../../test/utils/fake-relay')).fakeRelay.hocuspocus)
vi.mock('../co-editing/socket', async importOriginal => (await import('../../../test/utils/fake-relay')).fakeRelay.tabbed(await importOriginal<typeof import('../co-editing/socket')>()))
const steps = vi.hoisted(() => [] as string[])
mockNuxtImport<typeof useCwaFieldSaver>('useCwaFieldSaver', original => (...args: Parameters<typeof original>) => {
  const saver = original(...args)
  for (const step of ['pending', 'saving', 'saved', 'failed', 'conflict', 'resolved'] as const) {
    const told = saver[step] as (...told: unknown[]) => void
    Object.assign(saver, {
      [step]: (...with_: unknown[]) => {
        const resource = step === 'saved' ? with_[0] as { '@id': string, '_metadata': { version: number } } | undefined : undefined
        const named = resource ? `saved ${resource['@id']} v${resource._metadata.version}` : step
        steps.at(-1) === named || steps.push(named)
        return told(...with_)
      },
    })
  }
  return saver
})
mockNuxtImport<typeof useCwaRealtime>('useCwaRealtime', () => () => ({ peers: ref([]), send: () => true, on: () => () => {} }) as never)

const LIVE = '/component/html_contents/contract-live'
const DRAFT = '/component/html_contents/contract-draft'
const textRoom = (iri: string, epoch = 0) => `${iri}#html@${epoch}`
let NAME = textRoom(DRAFT)
const texts = createTexts([])
const mounted: VueWrapper[] = []

type Stored = { '@id': string, '_metadata': { version: number } & Record<string, unknown> } & Record<string, unknown>
const live = (version = 1, html = '<p>Live</p>'): Stored => ({ '@id': LIVE, '@type': 'HtmlContent', html, '_metadata': { persisted: true, version, publishable: { published: true } } })
const draft = (version = 1, html = '<p>Draft</p>'): Stored => ({ '@id': DRAFT, '@type': 'HtmlContent', html, 'publishedResource': LIVE, '_metadata': { persisted: true, version, publishable: { published: false } } })

const Field = defineComponent({
  props: { iri: { type: String, required: true } },
  setup(props) {
    const model = useCwaResourceModel<string>(toRef(props, 'iri'), 'html')
    return () => h(CwaTipTapEditor, { model, iri: props.iri, field: 'html', label: 'Body' })
  },
})

type Gate = { open?: Promise<void>, fail?: boolean, never?: boolean }
type Saved = { iri: string, version: number, html: string }

function contract({ seeded = [live(), draft()], on = DRAFT }: { seeded?: Stored[], on?: string } = {}) {
  const $cwa = useCwa()
  const calls: string[] = []
  const gates: Gate[] = []
  const ats: Record<string, Saved> = {}
  const stored = (iri: string) => $cwa.resources.getResource(iri).value?.data as Stored | undefined
  const versionAt = (iri: string) => stored(iri)?._metadata?.version
  const tellAll = (message: object) => server.providers(NAME).forEach(provider => provider.emit('stateless', { payload: JSON.stringify(message) }))
  NAME = textRoom(on)
  seeded.forEach(resource => $cwa.resourcesManager.storeResource({ resource: resource as never }))
  const shown = seeded.find(resource => resource['@id'] === on)!
  server.seeds[NAME] = shown.html as string
  ats[NAME] = { iri: shown['@id'], version: shown._metadata.version, html: shown.html as string }

  async function serverSaves(asker?: { provider: FakeProvider, payload: string }) {
    const at = ats[NAME]
    const target = at?.iri ?? LIVE
    const html = texts.toHtml(server.serverDoc(NAME))
    if (at && html === at.html) {
      calls.push(`server unchanged at ${target} v${at.version}`)
      asker && answerFlush(asker.provider, asker.payload, { saved: stored(target) })
      return
    }
    tellAll({ saving: true })
    calls.push(`server save ${target} ${html}`)
    const gate = gates.shift()
    if (gate?.never) {
      return
    }
    await gate?.open
    if (gate?.fail) {
      tellAll({ failed: 500 })
      asker && answerFlush(asker.provider, asker.payload, { failed: 500 })
      return
    }
    const version = (versionAt(target) ?? 0) + 1
    const answer = target === LIVE && !stored(DRAFT) ? draft(version, html!) : { ...stored(target), html, _metadata: { ...stored(target)!._metadata, version } } as Stored
    ats[NAME] = { iri: answer['@id'], version, html: html! }
    calls.push(`server answered ${answer['@id']} v${version}`)
    tellAll({ saved: answer })
    asker && answerFlush(asker.provider, asker.payload, { saved: answer })
    if (answer['@id'] !== target) {
      const to = textRoom(answer['@id'])
      server.moveText(NAME, to)
      ats[to] = { iri: answer['@id'], version, html: html! }
      NAME = to
    }
  }

  const actions = new Set<string>()
  const refusing = { actions: false }
  server.answer.window = (provider, message) => {
    if (message.type === 'start' && 'iri' in message.op) {
      actions.add(message.opId)
      calls.push(`start ${message.op.kind}`)
      provider.emit('stateless', { payload: JSON.stringify(refusing.actions ? { type: 'fail', opId: message.opId, reason: 'busy' } : { type: 'go', opId: message.opId }) })
    }
    message.type === 'done' && actions.has(message.opId) && calls.push(`done ${message.ok ? 'ok' : 'failed'}`)
  }

  server.answer.stateless = (provider, payload) => {
    if (payload.startsWith('{') && (JSON.parse(payload) as { flush?: string }).flush) {
      calls.push('flush')
      return serverSaves({ provider, payload })
    }
  }

  vi.spyOn($cwa.cwaFetch, 'fetch').mockImplementation((async (path: string, { method, headers, body }: { method: string, headers: Record<string, string>, body?: Record<string, unknown> }) => {
    const iri = path.split('?')[0]!
    if (method === 'DELETE') {
      calls.push(`delete ${path} If-Match ${headers['If-Match']}`)
      return undefined
    }
    calls.push(`publish ${path} If-Match ${headers['If-Match']}${body?.publishedAt ? '' : ' (not a publish)'}`)
    return { ...live((versionAt(LIVE) ?? 0) + 1, stored(iri)?.html as string), publishedAt: 'now' }
  }) as never)

  const iri = ref<string | undefined>(on)
  const wrapper = mount(defineComponent(() => () => iri.value ? h(Field, { iri: iri.value }) : null), { attachTo: document.body })
  mounted.push(wrapper)
  const editor = () => (wrapper.findComponent(CwaTipTapEditor).vm as unknown as { editor: Editor }).editor
  const shared = () => !!editor()?.extensionManager.extensions.some(extension => extension.name === 'collaboration')

  return {
    $cwa,
    calls,
    steps,
    wrapper,
    editor,
    ready: () => vi.waitFor(() => expect(shared()).toBe(true), { timeout: 4000 }),
    type: async (text: string) => {
      editor().commands.insertContentAt(editor().state.doc.content.size - 1, text)
      await nextTick()
    },
    moveTo: async (next: string | undefined) => {
      iri.value = next
      await nextTick()
      await nextTick()
    },
    stateAt: (at: string) => $cwa.resources.getResource(at).value?.fieldStates?.html,
    locked: () => editor().view.dom.getAttribute('aria-readonly') === 'true',
    publish: (at = DRAFT) => $cwa.resourcesManager.updateResource({ endpoint: at, data: { publishedAt: 'now' } }),
    serverSaves,
    holdServer() {
      let open!: () => void
      gates.push({ open: new Promise<void>(resolve => open = resolve) })
      return open
    },
    failServer: () => gates.push({ fail: true }),
    refuseActions: () => refusing.actions = true,
    neverAnswer: () => gates.push({ never: true }),
    async publishElsewhere() {
      const to = textRoom(LIVE, 1)
      server.lock(NAME, 'op-publish')
      server.providers(NAME).length && await vi.waitFor(() => expect(server.heard(NAME).some(heard => heard.type === 'locked')).toBe(true))
      server.seedRoom(to, NAME)
      $cwa.resourcesManager.storeResource({ resource: { ...live(2, texts.toHtml(server.serverDoc(NAME))!), draftResource: undefined } as never })
      $cwa.resourcesManager.removeResource({ resource: DRAFT } as never)
      server.unlock(NAME, { opId: 'op-publish', epoch: 1, base: server.save(NAME), name: LIVE })
      NAME = to
    },
  }
}

function editing($cwa: ReturnType<typeof useCwa>) {
  $cwa.admin.toggleEdit(true)
  const ignoreSignOut = vi.spyOn($cwa.admin, 'toggleEdit').mockImplementation(() => {})
  onTestFinished(() => {
    ignoreSignOut.mockRestore()
    $cwa.admin.toggleEdit(false)
    $cwa.admin.resourceStackManager.resetStack(true)
  })
}

const settled = () => new Promise(resolve => setTimeout(resolve, 20))

afterEach(() => {
  vi.useRealTimers()
  steps.length = 0
  mounted.splice(0).forEach(wrapper => wrapper.unmount())
  const $cwa = useCwa()
  $cwa.admin.resourceStackManager.forcePublishedVersion.value = undefined
  ;[DRAFT, LIVE].forEach(iri => $cwa.resourcesManager.removeResource({ resource: iri } as never))
  server.reset()
  document.body.innerHTML = ''
})

describe('the server-save contract of @cwa/nuxt, against CwaTipTapEditor, whose saves the site\'s server makes', () => {
  describe('typing and the server\'s save', () => {
    test('typing is pending at once, the server\'s own save shows as saving, and its answer is stored as saved', async () => {
      const page = contract()
      await page.ready()

      await page.type(' typed')
      await vi.waitFor(() => expect(page.stateAt(DRAFT)?.status).toBe('pending'))
      const atOnce = [page.stateAt(DRAFT)?.status, [...page.calls]]
      const open = page.holdServer()
      const saving = page.serverSaves()
      await nextTick()
      const whileSaving = page.stateAt(DRAFT)?.status
      open()
      await saving

      expect([atOnce, whileSaving, page.stateAt(DRAFT)?.status]).toEqual([['pending', []], 'saving', 'saved'])
      expect(page.steps).toEqual(['pending', 'saving', 'saved /component/html_contents/contract-draft v2'])
      expect(page.calls).toEqual(['server save /component/html_contents/contract-draft <p>Draft typed</p>', 'server answered /component/html_contents/contract-draft v2'])
      expect(page.$cwa.resources.getResource(DRAFT).value?.data).toMatchObject({ html: '<p>Draft typed</p>', _metadata: { version: 2 } })
    })
  })

  describe('Publish', () => {
    test('starts the publish with the text\'s server, asks it to save the waiting typing, stores its answer, publishes with that version, then tells the server it is done', async () => {
      const page = contract()
      await page.ready()
      await page.type(' typed')

      await page.publish()
      await settled()

      expect(page.steps).toEqual(['pending', 'saving', 'saved /component/html_contents/contract-draft v2'])
      expect(page.calls).toEqual([
        'start publish',
        'flush',
        'server save /component/html_contents/contract-draft <p>Draft typed</p>',
        'server answered /component/html_contents/contract-draft v2',
        'publish /component/html_contents/contract-draft If-Match "2"',
        'done ok',
      ])
    })

    test('publishes nothing, and saves nothing for it, when the text\'s server will not let the publish go ahead', async () => {
      const page = contract()
      await page.ready()
      await page.type(' typed')
      page.refuseActions()

      const published = await page.publish().catch(() => undefined)
      await settled()

      expect([published, page.calls, page.locked()]).toEqual([undefined, ['start publish'], false])
    })

    test('publishes nothing when the server refuses the save, and leaves the field in error, free to Retry', async () => {
      const page = contract()
      await page.ready()
      await page.type(' typed')
      page.failServer()

      expect(await page.publish()).toBeUndefined()
      await settled()

      expect(page.calls).toEqual(['start publish', 'flush', 'server save /component/html_contents/contract-draft <p>Draft typed</p>', 'done failed'])
      expect([page.stateAt(DRAFT)?.status, typeof findFailedFieldSaver(page.$cwa as never, DRAFT, 'html')?.failure?.retry, page.locked()]).toEqual(['error', 'function', false])
    })

    test('publishes nothing when the server does not answer within 10 seconds, and is free then', async () => {
      const page = contract()
      await page.ready()
      await page.type(' typed')
      page.neverAnswer()
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })

      let answered = false
      const publishing = page.publish().then((published: unknown) => {
        answered = true
        return published
      })
      await vi.advanceTimersByTimeAsync(FLUSH_MS - 1)
      const early = answered
      await vi.advanceTimersByTimeAsync(1)

      expect([early, await publishing, page.calls, page.locked()]).toEqual([false, undefined, ['start publish', 'flush', 'server save /component/html_contents/contract-draft <p>Draft typed</p>', 'done failed'], false])
    })

    test('after a failed save, Publish neither flushes nor publishes until Retry has saved it', async () => {
      const page = contract()
      await page.ready()
      await page.type(' typed')
      page.failServer()
      await page.serverSaves()
      page.calls.length = 0

      expect(await page.publish()).toBeUndefined()
      await settled()
      expect(page.calls).toEqual(['start publish', 'done failed'])

      page.calls.length = 0
      await findFailedFieldSaver(page.$cwa as never, DRAFT, 'html')!.failure!.retry!()
      await settled()
      expect(await page.publish()).toMatchObject({ '@id': LIVE })
      await settled()
      expect(page.calls).toEqual([
        'flush',
        'server save /component/html_contents/contract-draft <p>Draft typed</p>',
        'server answered /component/html_contents/contract-draft v2',
        'start publish',
        'publish /component/html_contents/contract-draft If-Match "2"',
        'done ok',
      ])
    })
  })

  describe('signing out, which settles every waiting save first', () => {
    const settleEverything = (page: ReturnType<typeof contract>) => (page.$cwa.auth as unknown as { settleWrites: () => Promise<void> }).settleWrites()

    test('sends the waiting typing through the server and waits for its answer', async () => {
      const page = contract()
      await page.ready()
      await page.type(' typed')
      const open = page.holdServer()
      let done = false
      const settling = settleEverything(page).then(() => done = true)
      await settled()
      const early = done
      open()
      await settling

      expect([early, page.calls, page.stateAt(DRAFT)?.status]).toEqual([false, ['flush', 'server save /component/html_contents/contract-draft <p>Draft typed</p>', 'server answered /component/html_contents/contract-draft v2'], 'saved'])
    })
  })

  describe('after its editor unmounts, as Done unmounts it', () => {
    test('is never flushed and holds no Publish, which still goes through the text\'s server', async () => {
      const page = contract()
      await page.ready()
      await page.type(' typed')

      page.wrapper.unmount()
      mounted.splice(0)
      await nextTick()

      expect(await page.publish()).toMatchObject({ '@id': LIVE })
      await settled()
      expect(page.calls).toEqual(['start publish', 'publish /component/html_contents/contract-draft If-Match "1"', 'done ok'])
    })
  })

  describe('a save into the live version, which the API answers with a new draft', () => {
    test('moves the selection and the field\'s state to the draft, and the editor\'s next save goes to the draft', async () => {
      const page = contract({ seeded: [live()], on: LIVE })
      const stack = page.$cwa.admin.resourceStackManager
      editing(page.$cwa)
      await stack.selectStack([{ iri: LIVE, domElements: ref([]), displayName: 'Text', clickTarget: document.body }] as never, 'page')
      await page.ready()
      await page.type(' first')
      await page.serverSaves()
      await nextTick()

      expect(stack.currentIri.value).toBe(DRAFT)
      await page.moveTo(DRAFT)
      await page.type(' second')
      await page.serverSaves()

      expect(page.calls).toEqual([
        'server save /component/html_contents/contract-live <p>Live first</p>',
        'server answered /component/html_contents/contract-draft v2',
        'server save /component/html_contents/contract-draft <p>Live first second</p>',
        'server answered /component/html_contents/contract-draft v3',
      ])
      expect([page.stateAt(DRAFT)?.status, page.stateAt(LIVE)?.status ?? 'idle']).toEqual(['saved', expect.not.stringMatching(/^saving$/)])
      expect([server.open(), page.editor().getHTML()]).toEqual([[textRoom(DRAFT)], '<p>Live first second</p>'])
    })
  })

  describe('another admin publishes the draft this editor is on', () => {
    test('the editor goes on to the published version\'s new room with every word typed, and no message', async () => {
      const page = contract()
      await page.ready()
      await page.type(' typed')

      await page.publishElsewhere()
      await page.moveTo(LIVE)
      await vi.waitFor(() => expect(server.open()).toEqual([textRoom(LIVE, 1)]))
      await page.ready()

      expect([page.editor().getHTML(), server.serverText(NAME)?.includes('typed'), page.wrapper.find('.cwa-tiptap-conflict').exists()]).toEqual(['<p>Draft typed</p>', true, false])
    })

    test('the editor unmounted while the draft is published holds no text of the gone draft, and opens the published version\'s room the server names', async () => {
      const page = contract()
      await page.ready()
      await page.moveTo(undefined)
      await page.publishElsewhere()
      const held = server.held.length

      await page.moveTo(LIVE)
      await vi.waitFor(() => expect(server.held.slice(held)).toEqual([textRoom(LIVE)]))
      server.moved(textRoom(LIVE), 1)
      await vi.waitFor(() => expect(server.open()).toEqual([textRoom(LIVE, 1)]))
      await page.ready()

      expect(page.editor().getHTML()).toBe('<p>Draft</p>')
    })
  })
})
