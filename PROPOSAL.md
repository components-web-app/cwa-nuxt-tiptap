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

**Decision (Daniel).** A change stored from outside is not merged into the shared text. It is applied to it for everyone at once. The people who typed since the last save are asked whether to keep theirs or load the new version. This replaces the two merge designs, A on `three-way` and B on `pm-merge`. Their model runs showed that merging loses or repeats words in cases Yjs cannot help with: typing in a removed block, a block retyped, an erase made while typing. Keeping removed blocks emptied until the next save, tried on `removed-block-prototype`, left 150 of the 164 known nested failures. Removing them at the second save left 114. Never removing them left 28, and left empty blocks in the stored HTML.

1. **A publish is not a change from outside.** The live version then holds HTML this text saved, so the text carries on. The next save goes to the live IRI, and the API makes a new draft from it.
2. **A version that is really different** (a restore, an edit through the API, another admin's model save) is applied to the shared text for every window at once, the restorer's included.
3. Just before applying it, the server keeps a **snapshot** of the shared text, unsaved typing included.
4. **Only people who typed since the last save are asked.** They choose "keep mine" or "load new".
5. **Keep mine.** The server writes the snapshot back as an ordinary edit. Every window sees it change back, the restorer's included, and it becomes the next save. The version from outside stays in History.
6. **Load new.** The snapshot is dropped.
7. Typing made between the change from outside and a keep-mine is replaced. Daniel accepts this.

#### Detection: what stays from pm-merge, and what goes

**Stays.** A save claims, in the state it writes before its HTML, the place it replaces and its HTML's hash (`>l 20 <hash>`). After its HTML write succeeds, the server adds the version (`@l 21`) and writes the state again, retrying on `412`. A version is the text's own when its `@` entry matches, or when a claim with its hash sits on the place it follows. The same goes for a version the document already shows. A refused state write reads the stored HTML again (846754e). A change from outside is taken in only through a state write with `If-Match`.

**Added for publish.** A version whose HTML hash equals the last `@` entry of any kind is the text's own HTML moved by a publish. It is recorded under its new place and not applied.

**Goes.**
- `merge.ts`, all 218 lines.
- `writeMerged` and `textHunks` in `y-document.ts`.
- `texts.outside`'s three-way step: it becomes "replace the text with this HTML", one `updateYFragment` from what is shown to the stored HTML.
- Bases: `replacedBy` and the base sort.
- `cwa:stored` now keeps only the newest `@` entry and the claims on it, not every place a base might come from.
- The `three-way` branch stays as history and is not merged.

#### The snapshot

It lives **in the Y document**, in a map `cwa:outside`: `{ id, html, version, asked }`.
- Being in the state written with `If-Match`, it reaches linked servers through Redis and survives a restart or a reload of the text.
- It is written in the same state write that applies the change from outside, so a refused write leaves neither.
- `html` is the text serialised just before the change, through the same `toHtml` a save uses, so keep-mine gives back exactly what would have been saved.
- `version` is the outside version it answers.

**How long it is kept.** Until someone answers, or the next change from outside replaces it. There is no timeout: an unanswered prompt keeps the outside version, which is already stored.

**Several changes from outside in a row.**
- If nobody typed since the snapshot, it is kept as it is: keep mine still means the text before the first change. Its `version` moves to the newest change.
- If someone typed since, a new snapshot replaces it, with a new `id` and the new typists. Windows showing the old prompt close it.
- A change from outside with nobody to ask (no typing since the last save) writes no snapshot and drops any old one.

#### Who is asked

The `changers` in `access.ts` are kept per server and hold cookies. They cannot be shared across servers, so the Y document says who typed instead.
- After each successful save, the server writes the state vector it saved into `cwa:outside.saved`.
- When it applies a change from outside, `asked` is every Yjs client whose clock is past that vector.
- The server's own clients are left out: the seed's `seedClientId`, and a fixed server client ID used for applying and putting back.
- `asked` holds Yjs client IDs, never cookies or user IDs.
- Each editor watches `cwa:outside` and shows the prompt when its own `doc.clientID` is in `asked`. No message is needed to show it, and it reaches windows on every server.
- **Limit:** a window reloaded after the change has a new client ID and is not asked. Its typing is in the snapshot, so anyone else who was asked can still keep it. Asking by person would need a user ID the server can share, which we do not have without the cookie.

#### Decisions

- **The first answer wins.** The server handles answers under the document's save mutex. The first answer for the current `id` clears `cwa:outside`, and every window's prompt closes. A later answer naming an old or cleared `id` is ignored.
- This avoids two people undoing each other: a keep-mine, then a load-new that would have to restore the outside version again. The outside version is in History either way.
- **If nobody answers,** the outside version stays and the prompt stays open, until someone answers or the next change from outside replaces it. Daniel may prefer the prompt to close at the next save; that is a one-line rule either way.
- Keep-mine is applied as an edit, then a normal save follows, so the restorer's window sees the text change back. If the restorer typed in between, that typing is replaced (point 7). The snapshot is saved as a new version; it does not write over the outside version.

#### Messages

These are stateless messages between the editor and the server, JSON strings alongside today's `refresh` and `flush`:
- **editor → server:** `{"outside":"keep","id":"…"}` or `{"outside":"load","id":"…"}`.
- **server → editor:** none are needed. The prompt opens and closes from `cwa:outside` in the Y document.
- The log gains `outside-asked` (how many were asked), `outside-kept` and `outside-loaded`, so CK can see them.

#### What we need from `@cwa/nuxt`

The module already shows a keep-theirs or keep-mine prompt (`RemoteChangeConflict`, `ConflictNotice`) for fields it saves. For a field the site's server saves, the editor needs a way to:
1. open that prompt for its field;
2. get the answer back, as `'mine' | 'theirs'`;
3. close it without an answer when someone else answered first or a newer change replaced it.

For example, `useCwaFieldSaver` could gain `conflict(): { answer: Promise<'mine' | 'theirs'>, close(): void }`. The coordinator is asking the module whether this is feasible. Until then, nothing here is built.

#### Tests

**Vitest, `shared-field.spec.ts`:**
- a restore replaces the text in every window, and the restorer's sees it;
- no prompt is opened when nobody typed since the last save;
- the prompt is opened only for clients that typed since the last save, on two servers;
- keep mine puts back the typing and saves it as a new version, with the restore still in History;
- load new drops the snapshot and leaves the restore;
- the first answer wins and a second is ignored;
- an answer with an old id is ignored;
- a second change from outside keeps the snapshot when nobody typed since, and replaces it when someone did;
- a publish with typing since is not a change from outside, and the next save makes a draft;
- a save of this text's own is never taken for a change from outside: kept from today, through claims;
- a refused state write applies neither the change nor the snapshot;
- the snapshot survives a server restart.

**Vitest, editor:** the prompt opens when the editor's client is in `asked` and closes when `cwa:outside` clears. The answer is sent as a stateless message.

**Model:** the world is kept, but outside changes become "apply" and the world gains a random answer per prompt: keep, load or none.
- **Invariant:** no word is lost, and none comes twice, except a word removed by a change from outside that was loaded or left unanswered, or a word typed between a change from outside and a keep-mine of it. With nobody answering, the text equals the newest outside version plus the typing since.
- **Also:** own saves are never applied as outside changes.
- The allowances for merging go: words that may come back, rewrites, cuts, typing during a cut, and the known removed-block seeds.
- Flat and nested modes run on seeds 1 to 6,000, as now.

**Playwright:**
- two admins type, a third restores an older version from History;
- both typists are asked;
- one keeps theirs, and all three windows show it with no other prompt;
- the restore is in History.

#### Line counts

**Removed, about 900 lines:**
- `merge.ts` (218);
- `outside-change.spec.ts` (256): a handful of its cases move to `shared-field.spec.ts`;
- `writeMerged` and `textHunks` (about 25);
- the three-way parts of `text.ts` (about 15);
- bases and pruning in `shared-field.ts` (about 50);
- the merge allowances in `shared-field-world.ts` (about 150);
- the known removed-block test and its seeds in the model (about 20);
- the merge replays (about 60).

**Added, about 120 lines of code and 250 of tests:**
- the snapshot, `asked` and the answer in `shared-field.ts` and `collaboration.ts` (about 80);
- the prompt in the editor (about 40);
- the tests above.

## Order of work

1. Move the files and specs here unchanged but for the new `@cwa/nuxt` methods, green.
2. `<CwaHtmlField>`, the `field` prop, CSS and build settings, each test first.
3. The migration guide in the README, CI, then the first alpha through staged publishing, as `@cwa/nuxt` does. Sites can start switching.
4. Split the editor, then a second alpha before the beta. Nothing public changes.
5. The module's playground uses the package; its copy goes.
6. The theme, template, docs and each site switch in their own sessions, live by the beta on 22 December.

## Not in this package

The first tap into rich text on iOS opens no keyboard. That fix belongs in `@cwa/nuxt`'s edit-on-click, so any editor that loads late gets it.
