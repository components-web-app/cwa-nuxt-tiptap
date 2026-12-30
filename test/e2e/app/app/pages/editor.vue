<template>
  <ClientOnly>
    <div
      :tabindex="selectOnClick ? 0 : undefined"
      @click="clickSelect"
    >
      <CwaHtmlField
        v-if="asSite && !trashed && fieldShown"
        :key="fieldKey"
        :iri="current"
        field="html"
        prose-class="prose"
      />
      <LazyCwaTipTapEditor
        v-else-if="!asSite && !trashed"
        :model="resourceModel"
        :iri="current"
        field="html"
        :disabled="deselected"
      />
    </div>
    <button
      v-if="selectOnClick"
      @click="$cwa.admin.toggleEdit(true)"
    >
      Edit
    </button>
    <button @click="deselected = !deselected">
      {{ deselected ? 'Select' : 'Deselect' }}
    </button>
    <button
      v-if="version === 'Draft'"
      @click="publish"
    >
      Publish now
    </button>
    <button
      v-if="version === 'Draft'"
      @click="deleteDraft"
    >
      Permanently delete draft
    </button>
    <button
      v-if="!trashed"
      @click="trash"
    >
      Move to Trash
    </button>
    <button
      v-if="gapOnLive"
      ref="barAction"
    >
      Bar action
    </button>
    <button @click="signOut">
      Sign out
    </button>
    <p data-testid="version">
      {{ version }}
    </p>
    <p data-testid="action">
      {{ outcome }}
    </p>
    <p
      v-if="states"
      data-testid="field-state"
    >
      {{ fieldState }}
    </p>
    <LazyCwaTipTapEditor
      v-if="$route.query.two !== undefined"
      :model="resourceModel"
      :iri="current"
      field="html"
      :disabled="false"
    />
    <CwaManagerPanelArea v-if="$route.query.panel !== undefined" />
    <p data-testid="stored">
      {{ stored }}
    </p>
  </ClientOnly>
</template>

<script setup lang="ts">
import type { Ref } from 'vue'
import { focusWhenReady } from '#cwa/admin/editing/action-focus'
import { CwaManagerPanelArea } from '#cwa/test-utils/manager-panel-area'

type Item = Record<string, any>
const route = useRoute()
const text = String(route.query.text ?? '1')
const iri = `/_api/component/html_contents/${text}`
const $cwa = useCwa()
const current = computed(() => $cwa.resources.findDraftComponentIri(iri).value ?? iri)
const resource = computed(() => $cwa.resources.getResource(current.value).value?.data as Item | undefined)
const stored = computed(() => resource.value?.html)
const version = computed(() => resource.value && (current.value === iri ? 'Live' : 'Draft'))
const deselected = ref(false)
const trashed = ref(false)
const outcome = ref('')
const states = route.query.states !== undefined
const asSite = route.query.site !== undefined
const selectOnClick = asSite && route.query.selectonclick !== undefined
const fieldKey = ref(0)
watch(current, (now, was) => route.query.remountonlive !== undefined && was !== iri && now === iri && fieldKey.value++, { flush: 'sync' })
const gapOnLive = route.query.gaponlive !== undefined
const fieldShown = ref(true)
const barAction = useTemplateRef<HTMLElement>('barAction')
watch(current, (now, was) => gapOnLive && was !== iri && now === iri && hideField(400))
function hideField(ms: number) {
  fieldShown.value = false
  setTimeout(() => fieldShown.value = true, ms)
}
const fieldState = computed(() => {
  const state = ($cwa.resources.getResource(current.value).value as { fieldStates?: Record<string, { status?: string, error?: { message?: string } }> } | undefined)?.fieldStates?.html
  return [state?.status, state?.error?.message].filter(Boolean).join(': ')
})
const { resourceModel } = useCwaHtmlField(current, 'html')
const LD = { 'accept': 'application/ld+json', 'content-type': 'application/merge-patch+json' }
const store = (item: Item) => $cwa.resourcesManager.storeResource({ resource: item as any })
let gate: Promise<void> | undefined
let open = () => {}

async function read() {
  const [seen, live] = await Promise.all([$fetch<Item>(`/fake${iri}`, { headers: LD }), $fetch<Item>(`/fake${iri}?published=true`, { headers: LD })])
  const gone = current.value !== seen['@id'] && current.value
  store(live)
  gone && gone !== iri && $cwa.resourcesManager.removeResource({ resource: gone })
  gone && gone !== iri && route.query.removaldeselects !== undefined && (deselected.value = true)
  seen['@id'] === iri || store(seen)
}

const versioned = (item: Item) => ({ ...LD, 'if-match': `"${item._metadata.version}"` })
const latest = (at: string) => $fetch<Item>(`/fake${at}`, { headers: LD })

async function run(action: Parameters<typeof $cwa.events.run>[0], change: () => Promise<unknown>) {
  outcome.value = `${action.name} running`
  try {
    await $cwa.events.run(action, async () => {
      await gate
      return change()
    })
    outcome.value = `${action.name} done`
  }
  catch (error) {
    outcome.value = `${action.name} failed: ${(error as Error).message}`
  }
  await read()
}

const publishAsSite = async () => {
  outcome.value = 'publish running'
  const published = await $cwa.resourcesManager.updateResource({ endpoint: current.value, data: { publishedAt: 'now' } })
  gapOnLive && focusWhenReady(() => barAction.value)
  outcome.value = published ? 'publish done' : 'publish failed'
}
const publish = () => asSite
  ? publishAsSite()
  : run({ name: 'publish', iri, targetIri: current.value }, async () => {
      const draft = await latest(iri)
      const published = await $fetch(`/fake${draft['@id']}`, { method: 'PATCH', body: { publishedAt: 'now' }, headers: versioned(draft) })
      route.query.publishdeselects === undefined || (deselected.value = true)
      return published
    })
const deleteDraft = () => run({ name: 'delete', iri, targetIri: current.value, recoverable: false }, async () => {
  const draft = await latest(iri)
  return $fetch(`/fake${draft['@id']}`, { method: 'DELETE', headers: versioned(draft) })
})
const restore = (html: string) => run({ name: 'restore', iri, targetIri: iri, from: 'history' }, async () => {
  const at = await latest(iri)
  return $fetch(`/fake${at['@id']}`, { method: 'PATCH', body: { html }, headers: versioned(at) })
})
const trash = () => run({ name: 'delete', iri, targetIri: current.value, recoverable: true }, async () => trashed.value = true)
const signOut = () => $cwa.auth.signOut()
const clickSelect = () => selectOnClick ? selectText() : route.query.clickselect === undefined || (deselected.value = false)

function selectText() {
  const stack = $cwa.admin.resourceStackManager as unknown as { currentResourceStack: Ref<Item[]>, showManager: Ref<boolean> }
  stack.currentResourceStack.value = [{ iri, domElements: ref([]), displayName: 'Text', childIris: computed(() => []) }]
  stack.showManager.value = true
}

onMounted(() => {
  read()
  asSite && !selectOnClick && $cwa.admin.toggleEdit(true)
  ;((asSite && !selectOnClick) || route.query.panel !== undefined) && selectText()
  const events = new EventSource(route.query.static === undefined ? '/fake/events' : 'data:text/event-stream,')
  events.onmessage = (event) => {
    const { resource: changed, text: of } = JSON.parse(event.data)
    of === text && (changed ? store(changed) : read())
  }
  onBeforeUnmount(() => events.close())
  Object.assign(window, {
    restore,
    publish,
    holdActions: () => gate = new Promise(resolve => open = resolve),
    editLive: (on: boolean) => $cwa.admin.resourceStackManager.forcePublishedVersion.value = on,
    releaseActions: () => {
      gate = undefined
      open()
    },
  })
})
</script>
