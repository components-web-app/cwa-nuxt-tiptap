# @cwa/nuxt-tiptap

The rich-text editor for [Components Web App](https://github.com/components-web-app/components-web-app) sites: [TipTap](https://tiptap.dev), edited on the page, with live co-editing. Visitors get plain HTML and never load the editor.

It needs [`@cwa/nuxt`](https://github.com/components-web-app/cwa-nuxt-module) 2.0.0-alpha.69 or later. Co-editing keeps its state in the API from `api-components-bundle` 2.0.0-alpha.37. During the alpha, any release may have breaking changes: read the [changelog](./CHANGELOG.md).

## Install

```sh
pnpm add @cwa/nuxt-tiptap
```

```ts
// nuxt.config.ts
export default defineNuxtConfig({
  modules: ['@cwa/nuxt', '@cwa/nuxt-tiptap'],
})
```

There are no module options. If your site turns auto-imports off, import `useCwaHtmlField` and `defineCwaTipTapConfig` from `#imports`.

## Use

```vue
<CwaHtmlField :iri="iri" />
<CwaHtmlField :iri="iri" field="intro" prose-class="prose" :config="{ h1: false, orderedList: true }" />
```

| Prop | What it does |
|---|---|
| `iri` | The component whose HTML this is |
| `field` | The field to show and edit. Default `html`. It is read once, so it can't change later |
| `prose-class` | Your classes for the text, used for visitors and in the editor. None by default |
| `config` | Which buttons show, in the menus and in the manager bar. `orderedList` and `blockquote` need `true`; `h1`, `h2`, `bold`, `italic`, `underline`, `link`, `language` and `bulletList` show unless `false` |
| `no-menu` | Hides the buttons, in the menus and in the manager bar. Keyboard shortcuts still work |

To change the HTML visitors see, such as adding ids to headings, a page template can `provide('transformHtml', html => …)`. The editor never loads or saves that version.

### Your own component

Use the editor on its own when you need different markup around it. Always use the `Lazy` tag inside `v-if="$cwa.admin.isEditing"`: without `Lazy`, visitors download the editor. Keep your HTML on screen until the editor says it is ready.

```vue
<template>
  <LazyCwaTipTapEditor
    v-if="$cwa.admin.isEditing"
    :model="resourceModel"
    :iri="iri"
    field="intro"
    :disabled="disableEditor"
    :hidden="!editorReady"
    editor-classes="prose"
    @ready="editorReady = true"
  />
  <div
    v-if="!$cwa.admin.isEditing || !editorReady"
    ref="container"
    v-cwa-html="html"
    class="prose"
  />
</template>

<script setup lang="ts">
const props = defineProps<{ iri: string }>()
const $cwa = useCwa()
const { resourceModel, disableEditor, editorReady } = useCwaHtmlField(toRef(props, 'iri'), 'intro')

const container = ref<HTMLElement | null>(null)
const html = computed(() => $cwa.resources.getResource(props.iri).value?.data?.intro ?? '')
const { vCwaHtml } = useCwaHtmlContent(container, html)
</script>
```

### Your own TipTap extensions

Add `app/tiptap.config.ts`. Only the editor loads this file. Import your extensions here and nowhere else, or visitors will download TipTap.

```ts
import { Highlight } from '@tiptap/extension-highlight'

export default defineCwaTipTapConfig({
  extensions: [Highlight],
  toStoredHtml: html => html.replaceAll('<blockquote>', '<blockquote class="quote">'),
})
```

Both settings are optional, and apply to every field on the site. `toStoredHtml` changes the HTML before it is saved, and the editor must read the result back as the same document. Extensions from your app and its layers are all used; for `toStoredHtml`, your app's wins.

Two copies of TipTap break the editor, so keep your extension packages on the same version as this one's. `pnpm why @tiptap/core` should list one version.

## Move from the copied editor

If `cwa add` put the editor in your site, let `cwa` replace it, working locally from a clean commit. Run `cwa remove component` for each component that needs `rich-text` (`question`, `html-content`), then for `rich-text`, and add them again. Stored text stays in the database. `cwa` stops if you changed any of those files: don't use `--force`, which deletes your changes, but follow the steps below.

Otherwise:

1. Install the package and add the module, as above.
2. Delete your copies, in your app or in its components layer (`themes/components/app/`):
   - `tiptap/co-editing.ts`, `heading-id.ts`, `language.ts` and every `y-*.ts`. Keep any extensions of your own
   - `components/TipTapHtmlEditor.vue`, `components/TipTap/BubbleMenuButton.vue` and `components/HtmlField.vue`
   - `composables/useHtmlField.ts` or `composables/useCustomHtmlComponent.ts`
   - the editor's build settings: the TipTap and Yjs entries in `optimizeDeps.include`, and the `build:manifest` hook for `TipTapHtmlEditor.vue`. In a components layer they are in `.config/rich-text/nuxt.config.ts`
3. Rename what your components use:

   | Before | Now |
   |---|---|
   | `<HtmlField>` | `<CwaHtmlField>` |
   | `<TipTapHtmlEditor>`, `<LazyTipTapHtmlEditor>` | `<LazyCwaTipTapEditor>` |
   | `useHtmlField(iri)`, `useCustomHtmlComponent(iri)` | `useCwaHtmlField(iri)` |
   | the `extensions` and `to-stored-html` props | `app/tiptap.config.ts`, for every field |

4. Pass `prose-class="prose max-w-none"` where you relied on the old `<HtmlField>` default.
5. Check each field's buttons, as older copies had other defaults:
   - The quote and numbered list buttons are off. If your copy showed them, pass `:config="{ blockquote: true }"` or `:config="{ orderedList: true }"`.
   - The language button is on. Where a field allows only some buttons, add `language: false`.
6. Remove `yjs`, `y-protocols` and every `@tiptap/*` package from your `package.json`, except those your own extensions import. Then install again.
7. Run `pnpm why yjs` and `pnpm why @tiptap/core`. Each should list one version.

## Co-editing

Admins share a text through your site's own Nuxt server. The module adds a WebSocket route at `/_cwa/collaboration`, so a proxy in front of the server must pass WebSocket upgrades on that path through. The server saves each text to the API as one of the admins editing it, with their cookies. A component not added yet, and the published version of a component with a draft, are edited alone and saved like any other field.

If your service worker leaves out chunks marked `adminOnly`, keep that: the editor is still marked. Stored text and co-editing state need no change.

## Develop

```sh
pnpm install
pnpm dev:prepare
pnpm lint
pnpm test
pnpm test:types
pnpm build
pnpm test:fresh-app
```

`test:fresh-app` installs the packed module in a new app, then type-checks, builds and serves it.

To release, rename **Unreleased** in the changelog to the version, set the same version in `package.json`, and push a `v` tag for it. CI stages the release on npm, where a maintainer approves it.
