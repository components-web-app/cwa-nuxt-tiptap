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
import { sharedTextName } from '../co-editing/shared-text'
import { FLUSH_MS } from '../co-editing/server-saves'
import { answerFlush, fakeCollaboration as server } from '../../../test/utils/fake-collaboration'
import type { FakeProvider } from '../../../test/utils/fake-collaboration'
import { moduleIsAtLeastAlpha } from '../../../test/utils/installed-module'
import { ledgerOf, outsideOf, setLedger } from '../server/text/records'
import { createTexts } from '../server/text/text'

vi.mock('#build/cwa-tiptap-config', () => ({ default: [] }))
vi.mock('@hocuspocus/provider', async () => (await import('../../../test/utils/fake-collaboration')).fakeCollaboration.hocuspocus)
vi.mock('../co-editing/socket', async importOriginal => (await import('../../../test/utils/fake-collaboration')).fakeCollaboration.tabbed(await importOriginal<typeof import('../co-editing/socket')>()))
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
let NAME = sharedTextName(DRAFT, 'html')
const texts = createTexts([])
const withBusy = moduleIsAtLeastAlpha(89)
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

function contract({ seeded = [live(), draft()], on = DRAFT }: { seeded?: Stored[], on?: string } = {}) {
  const $cwa = useCwa()
  const calls: string[] = []
  const gates: Gate[] = []
  const holds: string[] = []
  const stored = (iri: string) => $cwa.resources.getResource(iri).value?.data as Stored | undefined
  const versionAt = (iri: string) => stored(iri)?._metadata?.version
  const tellAll = (message: object) => server.providers(NAME).forEach(provider => provider.emit('stateless', { payload: JSON.stringify(message) }))
  NAME = sharedTextName(on, 'html')
  seeded.forEach(resource => $cwa.resourcesManager.storeResource({ resource: resource as never }))
  const shown = seeded.find(resource => resource['@id'] === on)!
  server.seeds[NAME] = shown.html as string
  setLedger(server.serverRecords(NAME), { ...ledgerOf(server.serverRecords(NAME)), at: { iri: shown['@id'], version: shown._metadata.version, html: shown.html as string } }, 'test')

  async function serverSaves(asker?: { provider: FakeProvider, payload: string }) {
    const at = ledgerOf(server.serverRecords(NAME)).at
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
    setLedger(server.serverRecords(NAME), { ...ledgerOf(server.serverRecords(NAME)), at: { iri: answer['@id'], version, html } }, 'test')
    calls.push(`server answered ${answer['@id']} v${version}`)
    tellAll({ saved: answer })
    asker && answerFlush(asker.provider, asker.payload, { saved: answer })
    if (answer['@id'] !== target) {
      const to = sharedTextName(answer['@id'], 'html')
      server.moveText(NAME, to)
      setLedger(server.serverRecords(to), { claims: [], at: { iri: answer['@id'], version, html } }, 'test')
      NAME = to
    }
  }

  server.answer.stateless = (provider, payload) => {
    const message = payload.startsWith('{') ? JSON.parse(payload) as { flush?: string, hold?: string | false, keep?: string, theirs?: string } : {}
    if (message.flush) {
      calls.push('flush')
      return serverSaves({ provider, payload })
    }
    if (message.hold !== undefined) {
      holds.push(`hold ${message.hold}`)
    }
    if (message.theirs) {
      outsideOf(server.serverRecords(NAME)).delete('replaced')
    }
    if (message.keep) {
      const records = server.serverRecords(NAME)
      const doc = server.serverDoc(NAME)
      doc.transact(() => texts.replace(doc, (outsideOf(records).get('replaced') as { html: string }).html))
      outsideOf(records).delete('replaced')
      return serverSaves()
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
    holds,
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
    serverReports(resource: Stored) {
      tellAll({ saving: true })
      tellAll({ saved: resource })
    },
    holdServer() {
      let open!: () => void
      gates.push({ open: new Promise<void>(resolve => open = resolve) })
      return open
    },
    failServer: () => gates.push({ fail: true }),
    neverAnswer: () => gates.push({ never: true }),
    publishElsewhere(mine?: string) {
      $cwa.resourcesManager.storeResource({ resource: { ...live(2, stored(DRAFT)!.html as string), draftResource: undefined } as never })
      $cwa.resourcesManager.removeResource({ resource: DRAFT } as never)
      const to = sharedTextName(LIVE, 'html')
      server.seeds[to] = stored(LIVE)!.html as string
      setLedger(server.serverRecords(to), { claims: [], at: { iri: LIVE, version: 2, html: server.seeds[to] } }, 'test')
      server.endText(NAME, () => mine)
      NAME = to
    },
    changeFromOutside(html: string) {
      const records = server.serverRecords(NAME)
      const doc = server.serverDoc(NAME)
      const mine = texts.toHtml(doc)
      const asked = server.providers(NAME).map(provider => provider.document.clientID)
      doc.transact(() => texts.replace(doc, html))
      setLedger(records, { ...ledgerOf(records), at: { iri: DRAFT, version: 3, html } }, 'test')
      outsideOf(records).set('replaced', { id: 'outside 1', html: mine, theirs: html, asked })
      $cwa.resourcesManager.storeResource({ resource: draft(3, html) as never })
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
    test('asks the server to save the waiting typing, stores its answer, then publishes with that version', async () => {
      const page = contract()
      await page.ready()
      await page.type(' typed')

      await page.publish()

      expect(page.steps).toEqual(['pending', 'saving', 'saved /component/html_contents/contract-draft v2'])
      expect(page.calls).toEqual([
        'flush',
        'server save /component/html_contents/contract-draft <p>Draft typed</p>',
        'server answered /component/html_contents/contract-draft v2',
        'publish /component/html_contents/contract-draft If-Match "2"',
      ])
    })

    test.runIf(withBusy)('holds the text read-only for every window before the flush, and frees it once published', async () => {
      const page = contract()
      await page.ready()
      await page.type(' typed')
      const open = page.holdServer()

      const publishing = page.publish()
      await settled()
      const before = page.editor().getHTML()
      await page.type('x')
      const whileHeld = [page.locked(), page.editor().getHTML() === before, [...page.holds], [...page.calls]]
      open()
      await publishing
      await settled()

      expect(whileHeld).toEqual([true, true, ['hold publishing'], ['flush', 'server save /component/html_contents/contract-draft <p>Draft typed</p>']])
      expect([page.locked(), page.holds, page.calls.at(-1)]).toEqual([false, ['hold publishing', 'hold false'], 'publish /component/html_contents/contract-draft If-Match "2"'])
    })

    test('publishes nothing when the server refuses the save, and leaves the field in error, free to Retry', async () => {
      const page = contract()
      await page.ready()
      await page.type(' typed')
      page.failServer()

      expect(await page.publish()).toBeUndefined()
      await nextTick()

      expect(page.calls).toEqual(['flush', 'server save /component/html_contents/contract-draft <p>Draft typed</p>'])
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

      expect([early, await publishing, page.calls, page.locked()]).toEqual([false, undefined, ['flush', 'server save /component/html_contents/contract-draft <p>Draft typed</p>'], false])
    })

    test('after a failed save, Publish neither flushes nor publishes until Retry has saved it', async () => {
      const page = contract()
      await page.ready()
      await page.type(' typed')
      page.failServer()
      await page.serverSaves()
      page.calls.length = 0

      expect(await page.publish()).toBeUndefined()
      expect(page.calls).toEqual([])

      await findFailedFieldSaver(page.$cwa as never, DRAFT, 'html')!.failure!.retry!()
      await settled()
      expect(await page.publish()).toMatchObject({ '@id': LIVE })
      expect(page.calls).toEqual([
        'flush',
        'server save /component/html_contents/contract-draft <p>Draft typed</p>',
        'server answered /component/html_contents/contract-draft v2',
        'publish /component/html_contents/contract-draft If-Match "2"',
      ])
    })
  })

  describe.runIf(withBusy)('Delete, which settles every version before it deletes', () => {
    test('holds the text, sends the waiting typing through the server and deletes only once its answer is stored', async () => {
      const page = contract()
      await page.ready()
      await page.type(' typed')
      const manager = page.$cwa.resourcesManager as unknown as { holdEdits: (iri: string, reason: string) => () => void, settleAll: (iri: string) => Promise<void> }
      const release = manager.holdEdits(DRAFT, 'deleting')
      await settled()
      const held = [page.locked(), [...page.holds]]

      await manager.settleAll(DRAFT)
      await page.$cwa.resourcesManager.deleteResource({ endpoint: DRAFT }, true)
      release()
      await nextTick()

      expect(held).toEqual([true, ['hold deleting']])
      expect(page.calls).toEqual([
        'flush',
        'server save /component/html_contents/contract-draft <p>Draft typed</p>',
        'server answered /component/html_contents/contract-draft v2',
        'delete /component/html_contents/contract-draft?published=false If-Match "2"',
      ])
    })

    test('never waits more than 10 seconds for a server that does not answer', async () => {
      const page = contract()
      await page.ready()
      await page.type(' typed')
      page.neverAnswer()
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      let done = false
      const settling = (page.$cwa.resourcesManager as unknown as { settleAll: (iri: string) => Promise<void> }).settleAll(DRAFT).then(() => done = true)

      await vi.advanceTimersByTimeAsync(FLUSH_MS - 1)
      const early = done
      await vi.advanceTimersByTimeAsync(1)
      await settling

      expect([early, done]).toEqual([false, true])
    })
  })

  describe.runIf(withBusy)('signing out, which settles every waiting save first', () => {
    const settleEverything = (page: ReturnType<typeof contract>) => (page.$cwa.resourcesManager as unknown as { settleEverything: () => Promise<void> }).settleEverything()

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

    test('leaves a held change from outside unanswered and sends nothing for it', async () => {
      const page = contract()
      await page.ready()
      await page.type(' mine')
      page.changeFromOutside('<p>Theirs</p>')
      await vi.waitFor(() => expect(page.stateAt(DRAFT)?.status).toBe('conflict'))

      await settleEverything(page)

      expect([page.calls, page.stateAt(DRAFT)?.status]).toEqual([[], 'conflict'])
    })
  })

  describe('a change from outside while this window has typing the server has not saved', () => {
    async function inConflict() {
      const page = contract()
      await page.ready()
      await page.type(' mine')
      page.changeFromOutside('<p>Theirs</p>')
      await vi.waitFor(() => expect(page.wrapper.find('[data-testid="remote-change"]').exists()).toBe(true))
      return page
    }

    test('holds this window: the field is in conflict, the editor read-only, and Publish sends nothing', async () => {
      const page = await inConflict()

      expect([page.stateAt(DRAFT), page.editor().isEditable, await page.publish(), page.calls]).toEqual([expect.objectContaining({ status: 'conflict', held: expect.objectContaining({ value: '<p>Theirs</p>' }) }), false, undefined, []])
    })

    test('a save the server reports during it is stored and leaves the conflict open', async () => {
      const page = await inConflict()

      page.serverReports(draft(4, '<p>Theirs</p>'))
      await nextTick()

      expect([page.$cwa.resources.getResource(DRAFT).value?.data?._metadata?.version, page.stateAt(DRAFT)?.status, page.editor().isEditable]).toEqual([4, 'conflict', false])
    })

    test('Use theirs shows their version, saves nothing and frees the editor and Publish', async () => {
      const page = await inConflict()

      await page.wrapper.find('[data-testid="remote-change-accept"]').trigger('click')
      await vi.waitFor(() => expect(page.editor().isEditable).toBe(true))

      expect([page.editor().getHTML(), page.stateAt(DRAFT)?.status === 'conflict', page.calls]).toEqual(['<p>Theirs</p>', false, []])
      expect(await page.publish()).toMatchObject({ '@id': LIVE })
      expect([page.calls.some(call => call.startsWith('server save')), page.calls.at(-1)]).toEqual([false, 'publish /component/html_contents/contract-draft If-Match "3"'])
    })

    test('Use theirs leaves nothing of this window\'s waiting to save, so Publish asks the server for no flush', async () => {
      const page = await inConflict()

      await page.wrapper.find('[data-testid="remote-change-accept"]').trigger('click')
      await vi.waitFor(() => expect(page.editor().isEditable).toBe(true))
      const status = page.stateAt(DRAFT)?.status
      await page.publish()

      expect([status, page.calls]).toEqual([undefined, ['publish /component/html_contents/contract-draft If-Match "3"']])
    })

    test('Keep mine sends this window\'s text through the server, then frees Publish', async () => {
      const page = await inConflict()

      await page.wrapper.find('[data-testid="remote-change-keep"]').trigger('click')
      await vi.waitFor(() => expect(page.calls).toHaveLength(2))
      await settled()

      expect([page.editor().getHTML(), page.stateAt(DRAFT)?.status === 'conflict']).toEqual(['<p>Draft mine</p>', false])
      expect(await page.publish()).toMatchObject({ '@id': LIVE })
      expect(page.calls).toEqual([
        'server save /component/html_contents/contract-draft <p>Draft mine</p>',
        'server answered /component/html_contents/contract-draft v4',
        'publish /component/html_contents/contract-draft If-Match "4"',
      ])
    })
  })

  describe('after its editor unmounts, as Done unmounts it', () => {
    test('is never flushed and holds no Publish', async () => {
      const page = contract()
      await page.ready()
      await page.type(' typed')

      page.wrapper.unmount()
      mounted.splice(0)
      await nextTick()

      expect(await page.publish()).toMatchObject({ '@id': LIVE })
      expect(page.calls).toEqual(['publish /component/html_contents/contract-draft If-Match "1"'])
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
      expect([server.open(), page.editor().getHTML()]).toEqual([[sharedTextName(DRAFT, 'html')], '<p>Live first second</p>'])
    })
  })

  describe('another admin publishes the draft this editor is on', () => {
    test('the editor goes on to the live version, says the draft is gone, and asks once whether to keep the typing the server sent back, which Keep mine puts back as an edit', async () => {
      const page = contract()
      await page.ready()
      await page.type(' typed')

      page.publishElsewhere('<p>Draft typed</p>')
      const failed = page.steps.at(-1)
      await page.moveTo(LIVE)
      await page.ready()
      await vi.waitFor(() => expect(page.wrapper.find('[data-testid="remote-change-keep"]').exists()).toBe(true))
      const before = page.editor().getHTML()
      await page.wrapper.find('[data-testid="remote-change-keep"]').trigger('click')
      await settled()

      expect([failed, before, page.editor().getHTML(), server.serverText(NAME)?.includes('typed'), page.wrapper.find('[data-testid="remote-change-keep"]').exists()]).toEqual(['failed', '<p>Draft</p>', '<p>Draft typed</p>', true, false])
    })

    test('the editor unmounted while the draft is gone holds no text of the gone draft, and opens the live version\'s text once mounted on it', async () => {
      const page = contract()
      await page.ready()
      const held = server.held.length

      page.publishElsewhere()
      await page.moveTo(undefined)
      await page.moveTo(LIVE)
      await page.ready()

      expect([server.held.slice(held), page.editor().getHTML(), server.open()]).toEqual([[sharedTextName(LIVE, 'html')], '<p>Draft</p>', [sharedTextName(LIVE, 'html')]])
    })
  })
})
