# Proposal: the CWA rich-text editor as a package

Status: agreed on 2026-12-18.

## Why

The editor is about 1,400 lines (a 586-line component, its menu button and eight helper files) that each site copies into its own `app/`. A fix reaches a site only when someone copies it again. The reference in `cwa-nuxt-module`'s playground, the template and the `rich-text` theme component agree on the helpers today. Nine sites carry their own copy: their prepared updates match the theme's editor exactly, but some of their current checkouts are from before the fixes for doubled text ([#605](https://github.com/components-web-app/cwa-nuxt-module/issues/605)) and lost focus ([#606](https://github.com/components-web-app/cwa-nuxt-module/issues/606)). Between them they use the editor in 54 places, for fields such as `title`, `quote` and `htmlA` as well as `html`. The specs live only with the reference, so every copy is untested. As a package, a fix is a version bump.

It is separate from `@cwa/nuxt` because not every site wants TipTap or Yjs.

## What a site gets

```ts
// nuxt.config.ts
modules: ['@cwa/nuxt', '@cwa/nuxt-tiptap']
```

```vue
<CwaHtmlField :iri="iri" field="html" prose-class="prose" :config="{ h1: false, orderedList: true }" />
```

| Public name | Job |
|---|---|
| `<CwaHtmlField>` | The HTML for visitors; the editor for an admin in edit mode, swapped in once ready. Today's `HtmlField`, plus a `field` prop (default `html`), which is fixed to `html` now |
| `<CwaTipTapEditor>` | The editor alone, for a site's own component. Today's `TipTapHtmlEditor`, always loaded lazily |
| `useCwaHtmlField(iri, field?)` | The model, when the editor is disabled, and when it is ready. Today's `useHtmlField` |

The editor's props are `config` and `noMenu`. A site's own `extensions` and `toStoredHtml` go in an optional `app/tiptap.config.ts`, wrapped in `defineCwaTipTapConfig`. The module finds it by name in the app and its layers, and only the editor imports it, so it never reaches visitors. `HeadingId`, `Language` and the Yjs files stay internal. There are no module options until something needs one.

## What moves

- From `cwa-nuxt-module/playground/app`: `tiptap/*` with its specs, `components/TipTapHtmlEditor.vue` with its spec, `components/TipTap/BubbleMenuButton.vue`, and `composables/useCustomHtmlComponent.ts` with its spec (the theme's `useHtmlField.ts` is the same code; the sites' copies also take a field).
- From the `rich-text` theme component: the four extra props, `HtmlField.vue`, and the build settings (pre-bundling, no prefetch hint, `adminOnly` chunk).
- The editor component is then split: see "Splitting the editor".

## What changes on the way

1. **Plain CSS instead of Tailwind classes** for the menus, the placeholder and the editor, because an app's Tailwind does not read `node_modules`. The menus get square corners, as the rest of the admin has.
2. **The module does the build settings**, so a site adds nothing to its `nuxt.config.ts`.
3. **One copy of Yjs and ProseMirror:** TipTap and Yjs are the package's dependencies, and a site removes its own. The module does not dedupe them, as that would make a site's older copy win. A site with its own `extensions` imports from a `@tiptap/*` version that resolves to the same single copy.

## Who installs it

`@cwa/nuxt` never requires this package. The `rich-text` theme component brings it in, and `html-content` and `question` need `rich-text`, so the CLI adds it with them.

## Touch screens

A phone shows its own copy and paste menu on selected text, where our floating menu would be. The formatting buttons go in the manager bar instead, in a panel that slides up over the tab content. A title and a close button replace the tabs; the status icons and Publish stay.

- **`@cwa/nuxt` provides** `useCwaManagerPanel` and `useCwaManagerPanelView`, the bar's height and motion, keeping the keyboard open when a button is tapped, and the screen flags of `useCwaScreen`.
- **This package provides** the panel: `touch-panel.ts` decides when it is shown (a touch screen, while the text or the panel has focus), and `TextPanel.vue` holds its buttons and their Text style, Link and Language views. `buttons.ts` is the one list of buttons, for the menus and the panel.
- On a touch screen the floating menus are never shown, whatever the width; with a mouse they stay.

To try on a real phone: the bar hides while the page scrolls, so a new line may make the buttons blink.

## Needed first in `@cwa/nuxt`

The editor reads two internals today: `NEW_RESOURCE_IRI` (a component not added yet) and `getResourceTypeFromIri` with `CwaResourceTypes` (whether the resource is page data). `@cwa/nuxt` makes them public first, as `$cwa.resources.isNewResource(iri)`, `$cwa.resources.getResourceTypeFromIri(iri)` and the auto-imported `CwaResourceTypes`, and the release with them is this package's minimum version. There are no deep imports.

## Layers

TipTap plugs into the HTML field, so another editor could take its place later. Each folder has one job, and the first two never import TipTap or ProseMirror:

| Folder in `src/runtime/` | Holds |
|---|---|
| `html-field/` | `<CwaHtmlField>`, `useCwaHtmlField`, and the types of the props and `ready` event any editor must have |
| `co-editing/` | The name of each shared text, and the tab's one WebSocket to the site's server |
| `server/` | The site's own Hocuspocus, which loads each shared text from the API and saves it back. It is given the same TipTap extensions as the editor, so both read and write HTML alike |
| `tiptap/` | `<CwaTipTapEditor>`, those two functions, the extensions, the menus and the popovers |

Only one file in `html-field/` names the TipTap editor. There is no registry or option for choosing an editor until there is a second one. A field's stored Yjs state belongs to the editor that wrote it, so changing editor must start that state again from the HTML.

## Proposed tests

Moved unchanged apart from imports, about 2,900 lines: the Yjs sync, session, state, seed and cursor specs, the heading id and language specs, the editor spec and the `useCustomHtmlComponent` spec. They must pass before anything is refactored.

New:

| Test | Proves |
|---|---|
| `<CwaHtmlField>` renders only the HTML for a visitor, and the server sends it | Visitors never mount the editor |
| In edit mode the HTML stays until the editor says it is ready, then goes in the same render | No blank frame |
| `field="intro"` reads, edits and co-edits `intro`, never `html` | The new `field` prop |
| `config` and `noMenu` each do their job, and so do `extensions` and `toStoredHtml` from `tiptap.config.ts` | None of these had tests |
| The build fails on an `@cwa/nuxt` older than this package needs, naming both versions | A clear error |
| After the manifest hook, no chunk lists the editor in `dynamicImports`, and its chunk is `adminOnly` | No prefetch for visitors |
| A built playground page preloads no TipTap, ProseMirror or Yjs chunk | The same, on real output |
| A packed install in a fresh app builds, type-checks strict and not strict, and holds one `yjs` | What npm users get works |
| No source file imports `#cwa/` outside `#cwa/composables/` | Public API only |
| No file in `html-field/` or `co-editing/` imports `@tiptap/*` or ProseMirror | Another editor can reuse them |
| The HTML field works with a stand-in editor that has only the agreed props and event | The same, in use |
| A page template's `transformHtml` changes what visitors see, never what the editor loads or saves | Heading ids keep working and are not stored |

The browser scenarios (two admins typing, carets, drafts) stay in `cwa-nuxt-module`, whose playground then installs this package in place of its own copy.

## Splitting the editor

Code is moved, not rewritten: one piece per commit, with the moved editor spec passing unchanged after each. Every piece is internal, gets its inputs passed in, and has its own mutation-checked spec. In this order, the riskiest last:

| Piece | Its one job | Its spec proves |
|---|---|---|
| Extension list | The TipTap extensions, alone or shared | Both give the same schema; only the shared one drops TipTap's undo; a site's `extensions` come last |
| Menu buttons, and a component for each menu | Which buttons show, from one list | The defaults; `orderedList` and `blockquote` only when `true`; `false` hides a button; no empty-line menu without buttons |
| Mark popover | Opening, applying and removing a link or language | It opens with the mark's current values; apply and remove cover the whole mark; closing refocuses the editor |
| Draft state | Whether this editor works alone, and whether its draft was deleted | Alone for a new component and for a published version beside its draft; a published draft is not a deleted one |
| Remote cursors | Whose cursors are drawn | Only windows focused in this field, with their name and colour |
| Editor instance | Building, replacing and destroying the editor | The old editor goes on the next tick; caret and focus carry over; focus that moved elsewhere is not taken back |
| Co-editing | Holding a shared text, and showing its saved state | Only the site's server saves it; Publish waits for that save; a save from outside reaches each window once, from the server |

The component keeps its props, wiring and template. The `y-*.ts` files stay as they are.

## Co-editing

Each site's own Nuxt server holds the texts being edited, with Hocuspocus at `/_cwa/collaboration`. A tab opens one WebSocket there, however many texts it shows.

- **Only the server saves.** An editor in a shared text never writes its field's model. The server saves the HTML and the Yjs state to the API with `If-Match`, as an admin still editing the text, with that admin's cookie. On a `412` it takes in what was stored and tries again.
- **The server says how saving goes.** It sends `saving`, then `saved` with the API's resource, minus the user who wrote it, or `failed` with the status. The editor passes these to `useCwaFieldSaver`. Publish calls its `flush`, which asks the server to save now and resolves with the resource, or `false` after 10 seconds.
- **One text per version.** A text is named by its published IRI and field, so two people on one draft share it. A component not added yet, and the published version beside a draft, are edited alone through the model, and hold no shared text.
- **Who may join.** The server refuses a connection with no cookie, a bad name or a cookie the API refuses. Signing out closes the tab's connection.
- Visitors open no socket and load none of this.

### A change made outside: apply it, and let whoever typed keep theirs

**Decision (Daniel).** A change stored from outside is not merged into the shared text. Merging lost or repeated words in cases Yjs cannot help with: typing in a removed block, a block retyped, an erase made while typing. Design A (`three-way`), design B (pm-merge before this) and the removed-block prototype (`removed-block-prototype`, which left 150 of 164 known nested failures) are kept on their branches only.

1. **A publish is not a change from outside**, and neither is a save of the text's own. Typing carries on; the next save goes to the live IRI and the API makes a draft.
2. **A version really changed outside** (a restore, an edit through the API) is applied to the shared text for every window at once. The text just before it, with everyone's unsaved typing, is kept in the Y document (`cwa:outside`), written in the same state write.
3. **Only windows that typed since the last save are asked**, never one of the admin whose change it is.
4. **Each person decides for themselves.** "Use theirs" closes that person's prompt and changes nothing. "Keep mine" puts the kept text back as an edit, which every window sees and the next save stores as a new version; the change from outside stays in History. Others still asked are asked again about a newer change, and stop being asked once someone kept theirs.
5. **Nobody answering changes nothing**: the change from outside stays and the prompts stay open, with no timeout. Leaving the page unanswered drops that person's say.
6. Publish stays blocked for an admin still asked; `@cwa/nuxt` handles that.

**Detection.** A save claims, in the state it writes before its HTML, the place it replaces and its HTML's hash (`>l 20 <hash>`). After its HTML write succeeds, the server adds the version (`@l 21`) and writes the state again, retrying on `412`. A version is the text's own when its `@` entry matches, or when a claim with its hash sits on the place it follows. A version of the live IRI whose HTML is a draft's last `@` entry is a publish. A version the document already shows changes nothing. A refused state write reads the stored HTML again. A change from outside is applied only through a state write with `If-Match`; on `404` or `412` the server reads again.

**What is kept** (`cwa:outside` in the Y document, so it crosses linked servers through Redis and survives a restart):
- `saved`: the state vector of the document when the last saved HTML was made from it.
- `replaced`: `{ id, html, theirs, asked, kept? }`. `id` is the place of the change from outside; `html` the text before it; `theirs` the plain text of the version from outside, for the prompt; `asked` the Yjs client IDs to ask.
- `since`: the state vector when `replaced` was written.

**Who is asked.** The server lists the windows whose Yjs clients changed the document since `saved`, from the awareness states, which Hocuspocus shares across linked servers, and from the windows each linked server names in its catch-up answer, since a server loading the text fresh to apply the change has not heard the others' awareness yet. It cannot tell who made the change: the API leaves `lastWrite` out of a `GET` (`LastWriteResolver` returns nothing for safe methods). Each window can, from the resource its store got through Mercure, or from the restore's own answer, which carry `lastWrite`: a window whose signed-in user wrote the version `id` names is not asked, in every window of that admin, and one asked stops being asked when its store learns it. The same `lastWrite` names the restorer in the prompt, through presence. A window reloaded after the change has a new client ID and is not asked.

**Several changes in a row.** If nobody typed since `since`, a new change keeps the text from before the first change and moves `id` to the new one. If someone did, `html` is the text before the new change. If nobody at all typed since the last save, `replaced` stays as it is, for whoever has not answered.

**Linked servers first.** Before applying a change from outside, a server asks the site's other servers what they hold of the text, so typing still crossing Redis is in the text kept and in who is asked. It publishes its state vector on `cwa-catch-up`; each other server holding the text answers on `cwa-catch-up:<id>` with what the requester lacks and the windows it holds the text for, or with nothing. The requester waits for as many answers as the channel has other subscribers, or 2 s, and carries on alone without Redis. A server never answers itself.

**What the model allows.** Two losses come from the editor binding, not this design, and the model names them in its trace rather than failing: a text diff that hands letters between a typed word and one erased beside it at the same time, and typing into a block whose type another server changed at the same time, which replaces the block. A word is also lost when its server stops without storing it before any other server got it, and a change from outside is applied while it is still crossing Redis: no server holds it to answer the catch-up.

**Keep mine.** The editor sends `{"keep": id}` as a stateless message. The server, under the document's save mutex and as that person, writes the kept text and `kept: true` to the state with `If-Match`, then applies it as an edit with that person's context, so Hocuspocus stores it. A keep for an `id` that is not the newest, or is kept already, does nothing. The next saved HTML drops a kept `replaced`.

**The editor** watches `cwa:outside`. When its own client is in `asked`, the change is not kept and it has not answered, it calls `saver.conflict({ user?, value: theirs, keepMine, loadNew })` from `@cwa/nuxt` (PR #838), with `user` the restorer's presence as `RemoteUser` when known. It calls `saver.resolved()` when the change is kept, gone or the text closes. It shows `saver.remoteChange` with the module's `CwaUiRemoteChangeConflict` beside the text, and builds no UI of its own.

**Tests.**
- `shared-field.spec.ts`: applied with what it replaced in the same state write; only windows that typed since the last save, never the restorer's; nothing kept when nobody typed; keep mine puts it back as an edit by the keeper and the next save stores it; a keep for an old or kept change does nothing; several changes in a row; an unanswered change stays when a later one finds no new typing; crossing to a linked server and surviving a restart. Own saves and publishes are never outside changes (kept from before).
- `peer-catch-up.spec.ts`: three servers; a server slower than 2 s; Redis down; no answer to itself, and none awaited when alone; a server without the text answers at once. `linked-servers.spec.ts`: nothing awaited while Redis is down.
- `replaced.spec.ts`: the question only for a window that typed, with their text and the restorer's name; keep sent, load sends nothing; not asked again after an answer; asked again about a newer change; closed when someone kept theirs or the text closes.
- `CwaTipTapEditor.saving.spec.ts`: the module's own prompt in the typing window only, with Keep mine reaching the server; the saver still told of typing while asked; the prompt closes once someone else kept theirs.
- The model: no word lost or repeated except one removed, or replaced by a change from outside or a keep as a server applied it; none comes back except through a change from outside or a keep; no server ever takes HTML nothing outside stored for a change from outside. Its allowances for merging are gone, and it plays keeps.
- Playwright: two people and the restorer type, a restore asks only the two, one uses theirs, the other keeps theirs, and every window and the stored text then hold every word.

## Order of work

1. Move the files and specs here unchanged but for the new `@cwa/nuxt` methods, green.
2. `<CwaHtmlField>`, the `field` prop, CSS and build settings, each test first.
3. The migration guide in the README, CI, then the first alpha through staged publishing, as `@cwa/nuxt` does. Sites can start switching.
4. Split the editor, then a second alpha before the beta. Nothing public changes.
5. The module's playground uses the package; its copy goes.
6. The theme, template, docs and each site switch in their own sessions, live by the beta on 22 December.

## Not in this package

The first tap into rich text on iOS opens no keyboard. That fix belongs in `@cwa/nuxt`'s edit-on-click, so any editor that loads late gets it.
