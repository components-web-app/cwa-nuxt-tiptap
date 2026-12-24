# @cwa/nuxt-tiptap

The rich-text editor for [Components Web App](https://github.com/components-web-app/components-web-app) sites: [TipTap](https://tiptap.dev), edited on the page, with live co-editing. Visitors get plain HTML and never load the editor.

It needs [`@cwa/nuxt`](https://github.com/components-web-app/cwa-nuxt-module) 2.0.0-alpha.88 or later. With alpha.88 it works, but Publish, Delete and Add don't lock the text and a failed save shows no toast: use alpha.89 or later for the locks and the toast. Co-editing keeps its state in the API from `api-components-bundle` 2.0.0-alpha.37. During the alpha, any release may have breaking changes: read the [changelog](./CHANGELOG.md).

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

Admins editing the same text see each other's typing as it happens.

### How the shared text works

Each version of a component's field has its own shared text, held by your site's own Nuxt server (see [Hosting](#hosting)): its draft has one, and its published version another. Typing merges with [Yjs](https://yjs.dev), and Undo only undoes your own typing.

The first save into a published version makes its draft, and every window editing it goes on in the draft's text with what it typed, caret and all. Publishing the draft, or deleting it permanently, ends the draft's text: its windows go on in the published version. Whoever typed in the draft since its last save is asked there whether to keep their text, which Keep mine puts back as an edit.

A component not added yet is edited alone, and saved like any other field.

**When it saves.** Only the server saves a shared text, and only when someone connected typed in it since the last save. It saves about half a second after typing stops, and at least every 2 seconds while someone keeps typing. Someone who leaves with typing not saved yet is saved as at once. The field shows saving, saved or failed, like any other field; a save still saving after 15 seconds shows as failed. **Publish** waits for the text to save, for up to 10 seconds.

The server saves to the API as one of the admins who typed since the last save, with their cookies, and holds an admin's cookies only while their WebSocket is open.

**What other admins see.**

- Who else is in the field, in their colour.
- Each other caret and selection, in its admin's colour and with their name. Your own other windows show as *You (other window)*.
- While a Publish, Delete or Add runs, the text is read-only in every window and says why, such as *Publishing…*. What you type goes in once it is done.
- A restore or other change from outside the editor is applied for everyone, and whoever typed since the last save chooses which text to keep (see [A change made outside the editor](#a-change-made-outside-the-editor)).

What this design accepts, such as two people editing the same spot in the same instant, is in [Known limits](#known-limits).

An admin's access is checked again every 15 seconds while they stay connected. Someone signed out in another browser, or whose access is removed, can keep receiving the text until the next check refuses them, so for up to about 15 seconds. When the API answers with an error instead, the check must fail for about 30 seconds before it closes the connection. One refusal (401 or 403) closes it. Signing out with the admin's own button closes the connection at once.

Each save goes to the API as one admin: the last to change the text since the save before. So History names that admin for everything saved then, including what others typed in the same couple of seconds.

### A change made outside the editor

A restore from History, or a write to the API by anything else, replaces the shared text for everyone editing it at once. Whoever typed since the last save is asked, in the save bar, to keep theirs or use the new version; the admin who made the change is not asked, in any of their windows, since their other windows simply show what they did. Until everyone asked has answered, or 2 minutes pass, the text is read-only in every window, so nothing is typed into a version someone may not keep. Each person answers for themselves: using the new version changes nothing, and keeping theirs puts their text back for everyone, as their next save. Nobody answering leaves the new version in place, and leaving the page without answering drops that person's version. Publishing is not a change made outside for the draft's text, which simply ends. For the published version's own text it is one: whoever typed there since its last save is asked.

### Known limits

- Two people editing the same spot in the same instant can garble a word: one erasing a word while the other types right beside it, or one turning a paragraph into a heading while the other types in it. Two people typing at the same spot at once can also have one's word split by the other's, as when the one who published types at once where the keys kept during the Publish go in; nothing is lost or doubled. This is a limit of TipTap's co-editing.
- On a site run on several servers, a server that crashes in the instant after sending typing to the others, just as a restore lands, can lose that typing. A normal stop or deploy saves first.
- On a site run on several servers, a change from outside makes the text read-only on the others before its text reaches them, but the two travel through Redis apart: typing in the instant between a server letting the text go and the changed text reaching it can be lost.
- With `@cwa/nuxt` 2.0.0-beta.1 and earlier, after "Permanently delete draft" the component is no longer selected, so its text is read-only until it is clicked again. A later `@cwa/nuxt` keeps it selected on its published version.
- A server that stops while the API is down can't save what was typed since the last save. It warns, naming each text; on a site run on several servers, another server where someone is still editing saves it.
- A single change over 1 MB, such as a very large paste, is refused.
- The published version of a component with a draft has a text of its own, and nothing shows that someone is editing the draft meanwhile. Its edits aren't carried into the draft, so publishing the draft later replaces them, asking whoever typed in the published version since its last save ([cwa-nuxt-module#855](https://github.com/components-web-app/cwa-nuxt-module/issues/855)).
- When a draft is published or deleted elsewhere, the question about the typing it held is asked in the published version without making it read-only, so someone else can type there before it is answered.
- On a site run on several servers, a server that missed the first save making the draft can let its windows type into the published version until the page moves them to the draft. That typing reaches the draft as a change from outside.
- A window that is offline while the first save makes the draft loses what it typed meanwhile, since it opens the draft's text afresh.
- A window that moves off a draft as it is published or deleted elsewhere, before the server has told it, or whose server restarted then, loses what it typed after the draft's last save. So does a window that moved to a draft published or deleted before the draft's text opened.
- A server that crashes in the instant after the first save made the draft, before it hands its text on to the draft, can leave the draft with that save's words twice, or with words taken out coming back.
- Typing is saved as the admin who typed it as they leave. If that save fails, as while the API is down, the server keeps the text for 10 minutes, holding no cookie, so it saves when that admin comes back, as their field's Retry does, or someone else types there; after that the typing is lost, and the server warns, naming the text.
- Someone signed out or refused has what they typed since the last save taken back out of the text, so a word typed in the second before signing out can go. If someone else's save is made in that same instant, the word can instead be saved with that save.
- A text is read-only in every window while it is locked; each window keeps its caret. While a Publish, Delete or Add runs, what is typed in a window that has the text focused is kept there and goes in at the caret once the action ends, and during a Publish or Add the window says so (a Delete can remove the component, so it doesn't promise it); while a question about a change from outside is open, new typing is refused. While someone who typed is asked whether to keep their text after a change from outside, until each window asked has answered or closed, for up to 2 minutes (nobody answering by then keeps the change from outside), typing that reaches the server meanwhile is taken back out, and the window it came from says so. While a Publish, Delete or Add runs, for up to 30 seconds, typing that reaches the server is kept: the action's own save carries what came before it, and what came after is saved once the action ends. A server that stops mid-action leaves no lock behind: on one server the text is opened again unlocked. On a site run on several servers, a server that stops cleanly lets go at once; the others keep a crashed server's lock for up to about a minute, until they stop hearing from it, and keep showing the typing it had not saved and treating its save as in progress just as long, though a Publish waits for that save no more than 8 seconds.
- On a site run on several servers, a server that Redis can't reach for over 30 seconds is taken for gone by the others until Redis is back: meanwhile they stop honouring its lock, and no longer wait for its save or for a change from outside it is applying.
- Permanently deleting a draft asks whoever typed in it since its last save, in the published version; Keep mine puts their text into a new draft.
- With WebSocket support on, Nitro's Node server accepts a WebSocket upgrade on any path. Only `/_cwa/collaboration` does anything with it.

### Hosting

The Nuxt server holds each shared text and each admin's WebSocket, so co-editing needs a long-running Node server: build with `node-server`, Nuxt's default, or another preset that keeps a server up. Serverless and edge presets, such as `vercel`, `netlify`, `aws-lambda` or `cloudflare-pages`, can't hold those connections, and the build warns when you use one.

| Environment variable | What it does |
|---|---|
| `NUXT_CWA_REDIS_URL` | Only for a site run on several Nuxt servers (the template's scaled mode): links them through Redis, so typing crosses between them at once. Use `rediss://` for TLS. The database is the path, such as `redis://redis:6379/1`. Leave it unset for one server |
| `NUXT_CWA_REDIS_PASSWORD` | The Redis password, when it isn't in the URL |
| `NUXT_CWA_COLLABORATION_LOG` | `true` or `1` logs one line per connection, save and Redis change on each server, with no cookies or text |

### Your proxy

The module adds a WebSocket route at `/_cwa/collaboration`. A proxy in front of the Nuxt server must:

- pass WebSocket upgrades on that path through, with long idle timeouts and no buffering;
- set `X-Forwarded-For` to the visitor's address, and `X-Forwarded-Host` to the host they reached, overwriting whatever the visitor sent, never adding to it.

The server checks a connection's `Origin` against `X-Forwarded-Host`. It counts failed joins by the last `X-Forwarded-For` address, or by the connection's own address when there is no such header, and once an address has failed 300 times in a minute, refuses its new joins without asking the API until the minute has room again; a signed-in admin already connected to this server still gets in. Behind a proxy that passes the visitor's own headers through, neither check holds, so don't run co-editing behind one. The CWA template's Caddy does both.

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

To release, rename **Unreleased** in the changelog to the version, set the same version in `package.json`, and push a `v` tag for it. CI stages the release on npm, where a maintainer approves it.
