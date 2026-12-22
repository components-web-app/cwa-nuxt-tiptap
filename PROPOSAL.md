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

### Taking in a change made outside (two designs, for Daniel to choose)

**The problem.** A save writes the Yjs state, then the HTML, each with `If-Match`. When something else writes the HTML (the API, a restore, a publish, a server that missed a message), the server must take that HTML in without losing typing it has not saved. It used to edit its document straight from what it held to the new HTML, and to tell its own saves from outside ones by IRI and version. CK's scaled run and a model test (thousands of random interleavings of typing, saves, Redis deliveries, outside writes, publishes and restores across two or three servers) found three ways that loses or repeats words:

1. Editing from what the server held to the new HTML deletes typing that is in the state but not yet in the HTML: a save whose state was written but whose HTML got `412` loses its words. Two servers taking the same change from different bases repeat words.
2. A save to the live IRI makes a new draft IRI, which the IRI rule did not count as the server's own save, so another server took that save in as an outside change.
3. The record sorted entries by version across IRIs. The live IRI's versions run far ahead of a new draft's, so the draft's newest entries were trimmed first.

**What both designs share.** A change made outside is applied three ways: from the HTML it replaced (the base) to the HTML it stored, onto the document as it is now. The shared document keeps the stored HTML it knows in the map `cwa:stored`, inside the Yjs state. A change is taken in only through a state write with `If-Match`; on `404` or `412` the server reads again and starts over. Restoring an old version writes a new version, so it is still a change from outside. Daniel chooses between two ways to do this.

**Design A, three-way (`three-way` branch, hocus.8).**

- The map holds the HTML of each place, live or draft and version (`l20`). A server adds it when its HTML write succeeds and then writes the state again. It knows its own saves from a record in `htmlHash`, of each save's hash and the place it replaced (`hash@l20`).
- On a copy of the document, step one goes to the base and step two to the stored HTML. Only step two's inserts and deletes are sent, through the Yjs delete set written by hand and inserts placed with `Y.Item`, word by word.
- A paragraph removed with unsaved typing in it is kept as a new paragraph, but only for top-level paragraphs.

**Design B, ProseMirror merge (`pm-merge` branch, hocus.9).**

- Each save first claims, in the state it writes before the HTML: the place it replaces, the hash of its HTML, and the HTML (`>l 20 <hash>`). A version whose hash matches a claim on the place it follows is the server's own. When the HTML write succeeds, the server adds the version (`@l 21`) and writes the state again, retrying on `412`. When it fails, the server drops its claim. Bases are only versions in the map, never claims, so a save that was refused is never taken for stored. A version taken in with no change, or one the document already shows, is added too, so a base is always there. `htmlHash` is the hash of the HTML stored; the record is gone.
- The merge uses ProseMirror only. Blocks are matched by content at every depth. A paragraph turned into a heading keeps its place, so the change outside still goes into it. Words are matched one by one, with the space before each. Marks are changed apart from text, so bolding a word cannot bring it back. Typing inside a removed block, at any depth, is kept as a paragraph where the block was, each run apart, with its marks. The result is written back to Yjs: with inserts before deletes inside each paragraph, so a word deleted since can stay deleted, and `updateYFragment` for the rest. It uses no Yjs internals.

**What the model found.** Model of two or three servers with typing, saves, refusals, Redis delays and changes from outside. Flat paragraphs, and nested quotes, lists and headings with erasing, retyping and marks:

| | Design A | Design B |
|---|---|---|
| Flat, seeds 1 to 300 (the same model for both) | 15 fail | 1 fails |
| Nested, seeds 1 to 300 (the same model for both) | 24 fail | 10 fail, all the case below |
| Flat, seeds 1 to 6,000 | not run | 4 fail: a word removed from outside comes back |
| Nested, seeds 1 to 6,000 | not run | 164 the case below; 27 others (21 lost, 6 come back) |
| Unsaved typing in an inner paragraph that the change removes (tests) | lost | kept |
| A block retyped, then changed outside (tests) | change dropped | taken in |
| Unsaved runs in a removed paragraph (tests) | glued, marks dropped | apart, marks kept |
| A refused save's state, read by a server that loads meanwhile | repeats that save's words | keeps them |
| Code against main (server files) | +257 lines, and Yjs internals | +290 lines, public APIs |

**The case neither design keeps.** When a change from outside removes a block, a word typed into that block on another server before that server receives the change is lost. Yjs drops an insert whose parent is deleted. Keeping it would mean emptying removed blocks first, and removing them at the next save once nothing was typed in them. Until then a reader would see empty blocks there. The model keeps these seeds as a test of their own, which fails if anything else is lost.

**What Design B allows.** A word erased on one server can come back when, at the same moment, a server takes in a change from outside that rewrote that word's block, and the erase had not reached it yet. The model allows this only for a word erased while a change from outside that rewrote a block was on its way to that server, and still stored.

**Trade-offs of Design B.**

- If a server stops between its HTML write and the state write after it, and the text is changed outside again before anyone saves, a later reader takes the change from the older base. That one save's words can then come twice. Design A has the same window.
- Saves of the same HTML from the same version by two servers share one claim. One server's refusal can drop the claim the other relies on. The state write after a successful save covers this.

## Order of work

1. Move the files and specs here unchanged but for the new `@cwa/nuxt` methods, green.
2. `<CwaHtmlField>`, the `field` prop, CSS and build settings, each test first.
3. The migration guide in the README, CI, then the first alpha through staged publishing, as `@cwa/nuxt` does. Sites can start switching.
4. Split the editor, then a second alpha before the beta. Nothing public changes.
5. The module's playground uses the package; its copy goes.
6. The theme, template, docs and each site switch in their own sessions, live by the beta on 22 December.

## Not in this package

The first tap into rich text on iOS opens no keyboard. That fix belongs in `@cwa/nuxt`'s edit-on-click, so any editor that loads late gets it.
