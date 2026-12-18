# Proposal: the CWA rich-text editor as a package

Status: the plan, names, tests and order of work were agreed on 2026-12-18. The two imports under "What it imports from `@cwa/nuxt`" are still to be agreed.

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

The editor's props stay as the template has them: `config`, `noMenu`, `extensions`, `toStoredHtml`. `HeadingId`, `Language` and the Yjs files stay internal. There are no module options until something needs one.

## What moves

- From `cwa-nuxt-module/playground/app`: `tiptap/*` with its specs, `components/TipTapHtmlEditor.vue` with its spec, `components/TipTap/BubbleMenuButton.vue`, and `composables/useCustomHtmlComponent.ts` with its spec (the theme's `useHtmlField.ts` is the same code; the sites' copies also take a field).
- From the `rich-text` theme component: the four extra props, `HtmlField.vue`, and the build settings (pre-bundling, no prefetch hint, `adminOnly` chunk).
- The editor component is then split: see "Splitting the editor".

## What changes on the way

1. **Plain CSS instead of Tailwind classes** for the menus, the placeholder and the editor, because an app's Tailwind does not read `node_modules`. The menus get square corners, as the rest of the admin has.
2. **The module does the build settings**, so a site adds nothing to its `nuxt.config.ts`.
3. **One copy of Yjs and ProseMirror:** TipTap and Yjs are the package's dependencies, and the module dedupes them. A site passing its own `extensions` imports them from its own `@tiptap/*`, on the same major.

## What it imports from `@cwa/nuxt`

No change to `@cwa/nuxt` is needed. Besides `#imports` and `#cwa/composables/*`, the editor keeps its two existing imports: `NEW_RESOURCE_IRI` from `#cwa/storage/stores/resources/state`, and `getResourceTypeFromIri` and `CwaResourceTypes` from `#cwa/resources/resource-utils`. The minimum version is 2.0.0-alpha.59.

## Proposed tests

Moved unchanged apart from imports, about 2,900 lines: the Yjs sync, session, state, seed and cursor specs, the heading id and language specs, the editor spec and the `useCustomHtmlComponent` spec. They must pass before anything is refactored.

New:

| Test | Proves |
|---|---|
| `<CwaHtmlField>` renders only the HTML for a visitor, and the server sends it | Visitors never mount the editor |
| In edit mode the HTML stays until the editor says it is ready, then goes in the same render | No blank frame |
| `field="intro"` reads, edits and co-edits `intro`, never `html` | The new `field` prop |
| `config`, `noMenu`, `extensions` and `toStoredHtml` each do their job | These props have no tests today |
| The module fails the build without `@cwa/nuxt`, naming what to add | A clear error |
| After the manifest hook, no chunk lists the editor in `dynamicImports`, and its chunk is `adminOnly` | No prefetch for visitors |
| A built playground page preloads no TipTap, ProseMirror or Yjs chunk | The same, on real output |
| A packed install in a fresh app builds, type-checks strict and not strict, and holds one `yjs` | What npm users get works |
| No source file imports `#cwa/` outside `#cwa/composables/` and the two files above | No other deep import |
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
| Co-editing session | Starting, ending and saving the shared document | One window saves for all; a save from outside is applied once, by that window; an unanswered save waits `ANSWER_MS`; ending stores a deleted draft's published HTML |

The component keeps its props, wiring and template. The `y-*.ts` files stay as they are.

## Order of work

1. Move the files and specs here unchanged, green.
2. `<CwaHtmlField>`, the `field` prop, CSS and build settings, each test first.
3. The migration guide in the README, CI, then the first alpha through staged publishing, as `@cwa/nuxt` does. Sites can start switching.
4. Split the editor, then a second alpha before the beta. Nothing public changes.
5. The module's playground uses the package; its copy goes.
6. The theme, template, docs and each site switch in their own sessions, live by the beta on 22 December.

## Not in this package

The first tap into rich text on iOS opens no keyboard. That fix belongs in `@cwa/nuxt`'s edit-on-click, so any editor that loads late gets it.
