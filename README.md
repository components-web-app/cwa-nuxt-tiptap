# @cwa/nuxt-tiptap

The rich-text editor for [Components Web App](https://github.com/components-web-app/components-web-app) sites: [TipTap](https://tiptap.dev), edited on the page, with live co-editing. Visitors get plain HTML and never load the editor.

It needs [`@cwa/nuxt`](https://github.com/components-web-app/cwa-nuxt-module) 2.0.0-beta.3 or later, and an API on the [API Components Bundle](https://github.com/components-web-app/api-components-bundle) 2.0.0-beta.3 or later.

## Install

It needs `@cwa/nuxt` 2.0.0-beta.3 or later, and an API on the API Components Bundle 2.0.0-beta.3 or later. The build refuses an older `@cwa/nuxt`, but nothing can check the API: on an older bundle every save fails, and the field shows *failed*.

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

To try what's on `main` before a release, install the edge build under the same name: `pnpm add @cwa/nuxt-tiptap@npm:@cwa/nuxt-tiptap-edge@latest`. Each push to `main` that passes CI publishes one, versioned `0.0.0-<minute>.<commit>`. It can change at any time. Nuxt's generated types name it by its own package name, `@cwa/nuxt-tiptap-edge`. If your type check then misses this module's types, map that name back in `nuxt.config.ts`:

```ts
typescript: {
  tsConfig: { compilerOptions: { paths: { '@cwa/nuxt-tiptap-edge': ['../node_modules/@cwa/nuxt-tiptap'] } } },
  nodeTsConfig: { compilerOptions: { paths: { '@cwa/nuxt-tiptap-edge': ['../node_modules/@cwa/nuxt-tiptap'] } } },
},
```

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

### Buttons

With a mouse, the editor has two menus. Selecting text shows H1, H2, Bold, Italic, Underline, Link and Language. An empty line shows H1, H2 and Bullet List.

On a touch screen, the buttons are in a panel in the manager bar instead, so they don't cover the text. The first names the style of the text you're in, such as **H1**, and opens the others: Text, the headings and the lists. Bold, Italic, Underline, Link and Language follow. Link and Language need some text selected first, or the cursor in a link or a marked passage.

Numbered List and Blockquote are off until you turn them on. Numbered List then shows on an empty line, and Blockquote on an empty line, on selected text and in the panel's styles.

`config` chooses the buttons for the menus and the panel alike, keyed `h1`, `h2`, `bold`, `italic`, `underline`, `link`, `language`, `bulletList`, `orderedList` and `blockquote`. `false` hides a button, and `true` shows an opt-in one:

```vue
<CwaHtmlField :iri="iri" :config="{ h1: false, orderedList: true, blockquote: true }" />
```

The menu on an empty line is hidden when none of its buttons shows, and the panel when no button shows. `no-menu` hides them all.

Hiding a button doesn't stop the style. The editor still has all of TipTap's `StarterKit`, so pasting and keyboard shortcuts, such as Ctrl+B or Cmd+B for bold, still apply it. To forbid a style, clean the HTML on the API.

Screen reader users move around a page by its headings, so a page reads best with one H1, usually its title. If your page templates already show the title as an H1, hide the editor's with `:config="{ h1: false }"`.

### Marking a passage's language

A passage in another language, such as a Welsh greeting on an English page, needs its own `lang`, so screen readers read it in that language. Select it and press **Language**. The button shows as on inside a passage that already has one.

With a mouse, **Language** opens `@cwa/nuxt`'s `<CwaUiLanguagePopover>`. Search for a language by name or code, or type any language tag, and choose a direction: Auto, Left to right or Right to left. Choosing a right-to-left language, such as Arabic, sets Right to left. **Apply** marks the selection, and **Remove language** unmarks it.

On a touch screen, **Language** lists common languages to tap, named in the browser's language, with **Remove language** for a passage that has one. Arabic, Hebrew, Persian and Urdu also set right to left. To use any other language, edit the text with a mouse.

The passage is saved as `<span lang="cy">`, with `dir` when a direction is set; Auto writes no `dir`. When the editor reads HTML, it keeps a `lang` only if it has the shape of a language tag, such as `cy` or `fr-CA`, and a `dir` only if it is `ltr`, `rtl` or `auto`.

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

`useCwaHtmlField(iri, field)` takes the IRI as a ref, and the field, `html` by default. It returns:

| Returned | What it is |
|---|---|
| `resourceModel` | The field's `useCwaResourceModel`, for the editor's `model` |
| `disableEditor` | `true` outside edit mode, while an earlier version is shown, and until the admin selects this component. A draft and its published version count as one component. For the editor's `disabled` |
| `editorReady` | Whether the editor is on the page. Set it to `true` on the editor's `ready` event. It goes back to `false` when edit mode turns off or an earlier version is shown |

`<LazyCwaTipTapEditor>` takes:

| Prop | What it does |
|---|---|
| `model`, `iri`, `field` | The field to edit. All three are needed |
| `disabled` | Shows the text without letting anyone type in it |
| `editor-classes` | Your classes for the text |
| `config`, `no-menu` | The buttons, as on `<CwaHtmlField>` |
| `label` | Names the field in the manager bar's save status. Default `Content` |

It emits `ready` once, when its text is on the page.

### Your own TipTap extensions

Add `app/tiptap.config.ts`. Only the editor loads this file. Import your extensions here and nowhere else, or visitors will download TipTap.

```ts
import { Highlight } from '@tiptap/extension-highlight'

export default defineCwaTipTapConfig({
  extensions: [Highlight],
  toStoredHtml: html => html.replaceAll('<br>', '<br />'),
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

Admins editing the same text see each other's typing as it happens. Typing merges with [Yjs](https://yjs.dev) and never conflicts, and Undo only undoes your own typing.

### How the shared text works

Each field of a component has one shared text, served by your site's own Nuxt servers (see [Hosting](#hosting)). It goes on across the component's draft and published versions: the first save into a published component makes its draft, and a Publish makes the draft live without moving anyone's editor. On a site run on several servers, every server holds the text and Redis keeps them in step, so it makes no difference which server you reach.

A component not added yet, and the live version shown beside a draft (*Edit live*), are edited alone, and saved like any other field.

**When it saves.** A server saves the text when someone connected to it changed it since the last save, about half a second after typing stops. The field shows saving, saved or failed, like any other field. **Publish** waits for the save.

**When the server can't be reached.** Your changes stay in your browser, and go to the server when it is back. Nothing is counted as sent until the server has it.

### Publish, Delete, Restore and changes from outside

While one runs, the text is read-only in every window for a moment and says why, such as *Publishing…*. Everyone's latest typing is saved first, so History has all of it.

If the change removed something of yours that wasn't saved yet, words or formatting, the editor tells you what changed, such as *Restored by Sam*, and offers:

- **Keep mine** puts your version back, as one more change. Anyone whose unsaved changes that removes is asked the same.
- **Use theirs** keeps the new text.
- **Copy** copies your version, so you can paste what you need.

Only you wait while you decide; everyone else carries on. Whoever made the change, and anyone with nothing unsaved, just sees the new text. The same message shows if your window was away while such a change ran and your unsaved changes are gone when it joins again.

### Known limits

- If a server crashes before it sends someone's latest typing on, and that person closes their window before joining again, that typing is lost.

### Hosting

The Nuxt server holds each shared text and each admin's WebSocket, so co-editing needs a long-running Node server: build with `node-server`, Nuxt's default, or another preset that keeps a server up. Serverless and edge presets, such as `vercel`, `netlify`, `aws-lambda` or `cloudflare-pages`, can't hold those connections, and the build warns when you use one.

| Environment variable | What it does |
|---|---|
| `NUXT_CWA_COLLABORATION_SECRET` | Required for co-editing: at least 32 characters, for example the output of `openssl rand -base64 48`. The server signs the records it keeps for each shared text, and the editor IDs it gives each window, with it, so every server of one site needs the same value. Without it, or with a shorter one, co-editing doesn't start: the server logs an error naming this setting, and editors see *The server for this text can't be reached.* Changing it starts each shared text again from its saved HTML the next time it is opened |
| `NUXT_CWA_CONTRIBUTORS_KEY` | Optional: an ECDSA P-256 private key in PEM, made with `openssl genpkey -algorithm EC -pkeyopt ec_paramgen_curve:P-256 -out contributors.pem`. With it, each save tells the API, signed, everyone whose changes it holds, so History names each of them. Give the API the matching public key, from `openssl pkey -in contributors.pem -pubout`, in its `change_history.contributors` settings; this needs the API bundle's `dev` at c68750b or later, or its beta.4. Use the same key on every server of a site. A value on one line can write its newlines as `\n`. A value that isn't a P-256 private key keeps co-editing from starting: the server logs an error naming this setting, and editors see *The server for this text can't be reached.* |
| `NUXT_CWA_REDIS_URL` | Needed for a site run on several Nuxt servers (the template's scaled mode): links them through Redis, so typing crosses between them at once. Use `rediss://` for TLS. The database is the path, such as `redis://redis:6379/1`. Run it with `maxmemory-policy noeviction`, so it never drops the keys the servers keep there. Leave it unset for one server |
| `NUXT_CWA_REDIS_PASSWORD` | The Redis password, when it isn't in the URL |
| `NUXT_CWA_COLLABORATION_LOG` | `true` or `1` logs one line per connection, save and Redis change on each server, with no cookies or text |

### Your proxy

The module adds a WebSocket route at `/_cwa/collaboration`, a plain `POST` route at `/_cwa/collaboration/id` that each editor asks before it joins a text, and a plain `POST` route at `/_cwa/collaboration/op` that a Publish, Delete or Restore uses when no editor is open on the text. A proxy in front of the Nuxt server must:

- pass all three through, the two `POST` routes with their JSON bodies, and WebSocket upgrades with long idle timeouts and no buffering;
- never cache `/_cwa/collaboration/id`: each answer is for one editor, once, and the server marks it `Cache-Control: private, no-store`;
- set `X-Forwarded-For` to the visitor's address, and `X-Forwarded-Host` to the host they reached, overwriting whatever the visitor sent, never adding to it.

The server checks the `Origin` of each connection and each `POST` against `X-Forwarded-Host`. It counts failed joins and failed asks for an editor ID together by the last `X-Forwarded-For` address, or by the connection's own address when there is no such header, and once an address has failed 300 times in a minute, refuses its new joins and asks without asking the API until the minute has room again; a signed-in admin already connected to this server still gets in. Behind a proxy that passes the visitor's own headers through, neither check holds, so don't run co-editing behind one. The CWA template's Caddy does both.

### One server for several sites

Each text is shared by the host it was opened on, so two sites served by one Nuxt server never share a text, even when their API addresses match. Make a site reachable on one host, redirecting the others (such as `www.`), so everyone editing it shares one text.

The server's calls to the API for a text happen outside any page request. To add headers to them for a site, such as one that tells your API which site it is, hook into them from a Nitro plugin:

```ts
// server/plugins/site-headers.ts
export default defineNitroPlugin((nitro) => {
  nitro.hooks.hook('cwa:collaboration:request', ({ host, headers }) => {
    headers['x-site'] = host
  })
})
```

`host` is the host the text was opened on, and every call for that text (joining, the regular access checks, loading, saving and refreshing) carries the headers you add.

`host` comes from `X-Forwarded-Host`, so it is the site the visitor reached only behind a proxy that overwrites that header, as above. Add nothing your API trusts beyond the person's own sign-in: a header that grants access by itself, such as an API key, would let anyone with a working sign-in on one site name another.

If your service worker leaves out chunks marked `adminOnly`, keep that: the editor is still marked. Stored text and co-editing state need no change.

## How it's built

```
src/
  module.ts                  registers only what a site uses: two components, two imports, the plugin and the routes
  build/                     build-time helpers: the site's tiptap.config, keeping the editor from visitors, the hosting warning
  runtime/
    html-field/              public: <CwaHtmlField>, useCwaHtmlField, and the contract any editor meets
    editor/                  TipTap: <CwaTipTapEditor> and defineCwaTipTapConfig
      extensions/            the schema the editor and the server both use
      menus/                 the floating menus and their popovers
      panel/                 the touch panel; buttons.ts is the one list of buttons
    co-editing/
      co-editing.ts          entry: CoEditing, one per app, builds the services below
      connection/            Connection: the tab's one socket to the server
      session/               TextSession: one field's shared text (join, lock, unlock, saves)
      conflict/              Conflict: mine or theirs (Keep mine, Use theirs, Copy)
    server/
      collaboration.ts       entry: CollaborationServer, builds the services below once
      access/                Access: who may connect, and which edits are theirs
      rooms/                 Rooms: Hocuspocus and its Redis extension, loading and storing texts
      saving/                Saver: one save at a time, with a connected person's cookie and If-Match
      operations/            Operations: lock, save, do the work, unlock with a notice
      html/                  HtmlDocument: HTML to a shared document and back
```

The rules for working on it are in [AGENTS.md](AGENTS.md).

## Develop

```sh
pnpm install
pnpm dev:prepare
pnpm lint
pnpm test
pnpm test:types
pnpm build
pnpm test:fresh-app
pnpm test:e2e
```

`test:fresh-app` installs the packed module in a new app, then type-checks, builds and serves it. `test:e2e` builds the test app and runs the browser tests in Chromium; CI runs them on every pull request and before a release, keeping a trace of any test that fails.

To release, rename **Unreleased** in the changelog to the version, set the same version in `package.json`, and push a `v` tag for it. CI stages the release on npm, where a maintainer approves it. Every push to `main` that passes CI also publishes `@cwa/nuxt-tiptap-edge` with no approval.
