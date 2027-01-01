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

Admins editing the same text see each other's typing as it happens.

### How the shared text works

Each field of a component has one shared text, held by your site's own Nuxt server (see [Hosting](#hosting)). It goes on across the component's draft and published versions: the first save into a published component makes its draft, and a Publish makes the draft live, and nobody's editor moves or is rebuilt. Each version is still its own resource in the API, with its own History. Typing merges with [Yjs](https://yjs.dev), and Undo only undoes your own typing. On a site run on several servers, one server looks after each text at a time, and takes over from another that stops.

A component not added yet, and the live version shown beside a draft (*Edit live*), are edited alone, and saved like any other field.

**When it saves.** Only the server saves a shared text, and only when someone connected typed in it since the last save. It saves about half a second after typing stops, and at least every 2 seconds while someone keeps typing. Someone who leaves with typing the server already holds but hasn't saved yet is saved at once; keys still on their way when the page closes can be lost. The field shows saving, saved or failed, like any other field; a save still saving after 15 seconds shows as failed. **Publish** waits for the text to save, for up to 10 seconds, and so does signing out.

Each save goes to the API as one admin: one who typed since the save before. With `NUXT_CWA_CONTRIBUTORS_KEY` set (see [Hosting](#hosting)), each save also tells the API, signed, everyone whose typing or erasing it holds, so History names each of them. Without it, History names only the admin who saved, for everything saved then, including what others typed in the same couple of seconds.

While the server taking over a text can't reach the API, windows opened meanwhile stay read-only, saying the server can't be reached, until it can.

**Publish, Delete and Restore.** While one runs, the text is read-only in every window for a moment and says why, such as *Publishing…*. Each window's latest typing is saved first, so History has everyone's work, and what you type meanwhile goes in once it is done. Deleting a draft takes every window to the live version's text; what you type while someone else deletes it, and your words that hadn't reached the server yet, are shown to you in the conflict message instead. **Keep mine** puts back only your own words, into the text as it is by then, so the deleted draft never comes back and what others typed since stays. A Delete from another tab or browser counts as someone else's, even when it is yours; after a Delete from the same tab, **Keep mine** puts back your whole text, which makes the draft again. Deleting the component leaves every window on it read-only, with the notice. Moving a component to Trash closes its editor, which saves at once; restoring it from Trash and Add don't lock the text.

**What other admins see.**

- Who else is in the field, in their colour.
- Each other caret and selection, in its admin's colour and with their name. Your own other windows show as *You (other window)*.
- A notice when someone else, or you in another window, publishes, deletes, restores or changes the text, such as *Published by Sam*. The name comes from History; with no entry there, it says *Changed outside the editor*.

What this design accepts, such as two people editing the same spot in the same instant, is in [Known limits](#known-limits).

An admin's access is checked again every 15 seconds while they stay connected. Someone signed out in another browser, or whose access is removed, can keep receiving the text until the next check refuses them, so for up to about 15 seconds. When the API answers with an error, or not at all, the check must fail for about 30 seconds before it closes the connection, and the editor joins again as soon as the API answers. One refusal (401 or 403) closes it, and what they typed since the last save is taken back out. Signing out with the admin's own button saves first, then closes the connection.

### A change made outside the editor

A restore from History, or a write to the API by anything else, replaces the shared text for everyone editing it. If you had typed something not saved yet, the editor tells you the text was changed, such as *Restored by Sam*, and offers:

- **Keep mine** puts your version back, replacing changes made since; History keeps both.
- **Use theirs** keeps the new text and drops yours.
- **Copy** copies your version, so you can paste what you need.

The text stays read-only in your window until you choose. If **Keep mine** can't start within about 10 seconds, the message comes back saying your version wasn't kept, so you can choose again, and keys you typed meanwhile wait until you do. Anyone who had nothing unsaved just sees the new text.

### Known limits

- Two people editing the same spot in the same instant can garble a word: one erasing a word while the other types right beside it, or one turning a paragraph into a heading while the other types in it. Nothing is doubled, but if one removes a whole paragraph while the other types in it, that typing goes with the paragraph. This is a limit of TipTap's co-editing.
- Leaving the page before your words show as saved can lose the ones that hadn't reached the server yet, and during a Publish, a Restore or a change made outside the editor any not saved yet. Wait for *saved*.
- A server that crashes can lose the typing on it that wasn't saved yet: usually only the last moments, but longer if Redis or another server failed just before. A normal stop or deploy saves first, and anyone who typed while it was away has their words put back with no message when nothing else changed. If two people both had unsaved words when it crashed, each is shown theirs in the conflict message. On a site run on several servers, typing pauses for up to 15 seconds while another server takes over the text.
- If your connection dropped more than 63 times with words still unsaved, as while the API is down, keys you press just as it comes back can be shown in the conflict message instead of going in.
- If your connection drops during a Delete and another server takes over the text before you are back, the keys you pressed meanwhile go in instead of being shown in the conflict message, which makes a new draft.
- A server that crashes during a Restore leaves the restore to the next server to take the text. If another server can't be reached meanwhile, what is typed isn't saved for up to about a minute while the restore is tried again, and nothing shows the wait.
- A server that stops being the text's owner just after the API went quiet or failed on saving a Publish, Restore, Keep mine or a change from outside, before its next save, can leave that change to be made again by the next server; if the text was changed from outside in those seconds too, one of the two can be lost or appear twice. History keeps both.
- A draft deleted outside the editor while the server holding the text is down, before that server has shown the delete, or in the seconds after a save made it before the server heard that save's answer, can leave its words to be saved again by the next server; History keeps them.
- If Redis or the server holding the text failed or stalled just before a Restore or a change from outside, someone can be shown the conflict message though none of their words was lost: words already saved, which can then appear twice, or, when they never heard that a Publish, Restore or other change had finished, unsaved words someone else erased meanwhile. History keeps them.
- If Redis restarts just before a Publish, Delete, Restore or change from outside, typing that hadn't yet reached the server holding the text can come back into the text after it, while its writer is also shown it in the conflict message. History keeps it.
- If Redis restarts and the server holding a text takes more than 2 seconds to load it again, as on a slow API or after a longer outage, anyone with unsaved words is shown them in the conflict message.
- If the API can't confirm someone's access for about 30 seconds, as when it is slow or down, their words not saved yet leave the text, and they are shown them in the conflict message once the API answers again: **Keep mine** puts them back. Someone who has already left by then loses those of their words that weren't saved as they left.
- If Redis restarts while a Publish, Delete, Restore or Keep mine is running, a change from outside made during it, such as the draft being deleted, can be undone by the unsaved words saved straight after. History keeps both.
- If the server can't record that a Delete didn't go through, because the API refuses or fails that write or the server stops first, people who rejoin the text can still be told it was *Deleted by…* though the draft is there. No words are lost, and the draft is never brought back.
- A server holding the text that stalls for longer than a takeover (about 15 s) and then comes back can remove words typed meanwhile inside paragraphs it had removed, or a change made outside meanwhile, without a message.
- On a site run on several servers, if Redis delays a Keep mine's lock on its way to your server by more than about 2 seconds, the conflict message comes back as though Keep mine hadn't started, while Keep mine still puts your version in. Nothing is lost: choosing **Keep mine** again changes nothing more, unless someone typed since.
- Someone who leaves just as Redis drops messages between servers can have their last typing saved late, or not at all if the draft is deleted outside meanwhile.
- On a site run on several servers, if Redis drops typing between them and your connection then moves to a server that missed words of yours already saved, you're shown your unsaved words in the conflict message and it joins again until that server catches up. Nothing is lost.
- A save the API stores only after the server stopped waiting for it, on an API more than 10 seconds slow, can bring back words a Publish, Delete or Restore removed after it was sent, or a deleted draft. They come back as a change from outside, and History keeps them.
- **Keep mine** replaces what others typed since the change, and they are told who kept their version. History keeps both. After someone else's Delete it puts in only your own words and the keys you pressed, unless someone else since removed the paragraph your keys went into, turned it into a heading or the like, or the server holding the text crashed or rebuilt its history; then it replaces what others typed since, as after any other change.
- After someone else's Delete, **Keep mine** puts in only what you typed and erased that the server never had, whether your window stayed connected or learnt of the Delete only when its connection came back. When any of it can't go in as you typed it, such as typing in a paragraph the Delete removed, splitting a paragraph of the draft or an undo, the message offers only **Use theirs** and **Copy**, for all of it.
- Words you typed inside a word someone else's Delete removed, kept with **Keep mine**, can go inside the live word put in its place.
- When your unsaved words were typed across more than 62 connections, as after many drops without a save, **Keep mine** after someone else's Delete is refused, and the message then offers only **Use theirs** and **Copy**.
- Keys you pressed through someone else's Delete that include Enter, kept with **Keep mine** after someone else typed in the same paragraph, can move their words to the end of the first half, or bring back what they erased there.
- If your connection drops while **Keep mine** runs after someone else's Delete, and someone else typed since, you can be shown your keys again although they went in. Choosing **Keep mine** again changes nothing more.
- Keys you pressed through someone else's Delete whose first key is the character just after where you pressed them, kept with **Keep mine** after someone else typed at that same place, can go inside their word.
- Without `NUXT_CWA_CONTRIBUTORS_KEY`, History records only who saved each change. In co-edited text, a save can include other people's typing.
- With it, a save names at most 50 people; anyone past the first 50 in order isn't named in that save.
- Typing whose server crashes, or loses Redis, before the server holding the text hears whose it is, is saved naming nobody for it.
- **Keep mine** names whoever chose it for all the text they kept.
- Turning a paragraph into a heading, or another change that TipTap makes by writing the paragraph again, names whoever made it for all the paragraph's words.
- Erasing words and typing the same ones again names you, though the text reads as it did.
- When two people erase the same words at once and the one whose erase took them out is then refused, the other isn't named for it.
- During a rolling deploy that adds `NUXT_CWA_CONTRIBUTORS_KEY`, saves sent through a server that doesn't have it yet name only who saved.
- Closing the page, or moving away, before you answer **Keep mine** or **Use theirs** loses your unsaved words.
- When a second conflict message is waiting behind the first and you choose **Keep mine** on the first, the second offers only **Copy** and **Use theirs**: copy what you need from it and paste it back in.
- Typing pauses while a Publish, Delete, Restore or Keep mine runs: about 2 seconds, and longer on a slow API. Keys you press meanwhile are kept and go in once it is done, except during a Delete started in another tab or browser, when they are shown in the conflict message.
- A tab knows its own Publish, Delete, Restore and Keep mine by the ID it gave them. Another editor of the text who starts one under an ID the tab used before a new server took the text over makes the tab take it as its own: it shows no notice for it, and keys it held through a Delete go into the text instead of the conflict message.
- Keys pressed while a Publish or Restore is starting go in at the nearest place in the new text, which can be inside a word.
- A Restore from a page that hasn't opened the text in an editor since you signed in reaches the others as a change from outside: anyone with unsaved words is shown them in the conflict message instead of having them saved first.
- A text you leave while a Publish, Delete or Restore holds it stays connected until that is done and you've answered any conflict message. If the connection drops meanwhile, it keeps trying to reconnect, and says so, until it can put your keys in, or, after a Delete, show them in the conflict message.
- Undo can't reach back past a Publish, Delete, Restore, Keep mine or a change made outside the editor.
- The live version shown beside a draft (*Edit live*) isn't co-edited: it's saved by the module like any other field, and nothing there shows who is editing the draft.
- A server that stops while the API is down can't save what was typed since the last save. It warns, naming each text; on a site run on several servers, another server where someone is still editing saves it.
- A save that fails while nobody is left editing, as while the API is down, is kept by the server for 10 minutes, so it saves when someone comes back to the text or uses the field's Retry; after that the typing is lost, and the server warns, naming the text.
- Someone signed out or refused has what they typed since the last save taken back out, so a word typed in the second before signing out can go. Anyone whose unsaved words that removes is shown them and can keep them. Words someone else typed inside the text taken out go with it; History keeps them.
- Taking a refused person's typing back out puts back what they erased, even where someone else erased or moved the same words in the same seconds before a save, when that other person was refused too or their erase reached the server only as their window reconnected; those words can then come back, or appear twice. History keeps both.
- Someone refused after their connection dropped and came back, when the save made as them as it dropped failed, has the words they typed before the drop taken back out too, but what they erased or restyled before the drop isn't put back as it was; History keeps it.
- Someone refused whose copy of the text hadn't yet caught up with the last Publish, Delete, Restore, Keep mine or change from outside, or with a new server taking the text, has their typing taken out but nothing they erased since the last save put back; History keeps it.
- Someone whose access is taken away while a save of their words is still on its way to the API, when that save gets a server error, no answer or another failure, has those words taken out of the text; if the save had in fact stored them, History keeps them.
- Someone refused just as a Publish, Delete, Restore or Keep mine sends its save has their unsaved typing taken out straight after it, so that save, a published one included, can still hold it. History keeps it.
- Someone whose unsaved words were inside the text of a person refused during their Keep mine can be shown the conflict message although Keep mine put those words back.
- A site run on several Nuxt servers must link them with Redis. Without it, each server looks after the text alone: typing doesn't cross between them, and their saves meet as changes from outside, which shows the conflict message. A server that sees another one saving the same text warns, naming `NUXT_CWA_REDIS_URL`.
- On a site run on several servers, editing pauses on a server that can't reach Redis until Redis is back: its editors join again and again, and after 20 seconds are read-only with *The server for this text can't be reached.* What they typed stays on screen. The server warns when Redis goes and when it is back.
- Changing `NUXT_CWA_COLLABORATION_SECRET` starts each shared text again from its saved HTML the next time it is opened. During a rolling deploy that changes it, servers on the old and new value can't read each other's records, so a text open across both can be rebuilt more than once, and anyone with unsaved words then is shown them. Change it only with every server stopped, or keep it.
- A single change over 1 MB, such as a very large paste, is refused.
- HTML the editor can't hold, such as an element or attribute none of its extensions reads, is removed from a text the first time it is saved from the editor; History keeps the earlier version. The editor keeps `class` and `title` but takes neither from a paste, even one copied from the same text. Add an extension for anything else your site writes through the API.
- The first time a text whose HTML from the API has a `class` or `title` loads after you deploy this version, everyone in it is shown that it was changed outside the editor, as the editor takes in what it used to drop.
- During a rolling deploy, or in a window opened before it until it is reloaded, typing in a paragraph or list removes its `class` and `title` again. History keeps them.
- Words not yet saved in a window joined more than a week ago, which then loses its connection, are shown to you to keep rather than put back by themselves.
- A text keeps its whole history while it is edited. Once that passes 1 MB, it is rebuilt from the saved HTML the next time someone opens the text after nobody had it open; anyone with the page still open then joins the rebuilt text. A text someone always has open keeps growing, on the server and in each window that has it open, and at 8 MB its saves fail and the server logs it.
- With WebSocket support on, Nitro's Node server accepts a WebSocket upgrade on any path. Only `/_cwa/collaboration` does anything with it.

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
