# CLAUDE.md

`@cwa/nuxt-tiptap`: the TipTap rich-text editor for CWA sites, with live co-editing over `@cwa/nuxt`. `@cwa/nuxt` never requires it: the `rich-text` theme brings it in.

## How we work

- **Tests first.** Explain the change and propose its Vitest tests, wait for Daniel's agreement, then write the test and the code. Break the code to see each test fail.
- **No narrative comments**, in code or specs: the test name carries the why. Every file in `src/` (not specs) starts with one line naming its job. Directives and licence headers stay.
- **Least exposure:** export and register only what a site uses. Share behaviour; never copy it.
- **Public API of `@cwa/nuxt` only**: `#imports`, `#cwa/composables/*` and the kit's components. Needing anything else is a change to propose in `@cwa/nuxt`, never a deep import.
- **No backward compatibility during the alpha**, and simple code over saving bytes.
- `CHANGELOG.md`: one short line under Unreleased for each change to the published package, linking its PR.
- Run `pnpm lint:fix`, `pnpm test`, `pnpm test:types` and `pnpm build` before pushing.

## Traps

- Tailwind in an app does not scan `node_modules`, so the package ships plain CSS, never utility classes.
- Two copies of `yjs` or ProseMirror in one app break the editor.
- Visitors must never load or prefetch the editor.
- The root `nuxt.config.ts` is for `nuxt-module-build prepare` only: it gives the types of `@cwa/nuxt`. Specs run in `playground/`.

## Layers

Each folder in `src/runtime/` has one job. `html-field/` and `co-editing/` never import TipTap or ProseMirror, so another editor could take TipTap's place; only one file in `html-field/` names the TipTap editor.

| Folder | Holds |
|---|---|
| `html-field/` | `<CwaHtmlField>`, `useCwaHtmlField`, and the props and `ready` event any editor must have |
| `co-editing/` | The browser side of a shared text: its name, the tab's one WebSocket, its server's saves, and the outside-change prompt |
| `tiptap/` | `<CwaTipTapEditor>`, the extensions, the menus, the popovers and the touch panel |
| `server/` | The site's own Hocuspocus. `access/` decides who may connect, `saving/` saves to the API as someone, `linking/` links servers through Redis, `text/` turns HTML into a shared document and back |

A site's own extensions and `toStoredHtml` go in `app/tiptap.config.ts`. Only the editor and the server import it. The server uses the editor's extensions, so both read and write HTML alike.

## Co-editing rules

- **Only the site's server saves** a shared text: to the API, with `If-Match`, only with the cookie of someone connected who typed since the last save, never retried as another. A cookie is held only while its connection is open: someone leaving with typing unsaved is saved as at once, and someone refused has their unsaved typing taken back out. It reports saving, saved and failed to `useCwaFieldSaver`; Publish waits for that save, or 10 seconds.
- **One text per version**, named by the published IRI and the field. A component not added yet, and the live version shown beside a draft, are edited alone through the model.
- **A publish, or a save of the text's own, is never a change from outside.**
- **A change from outside** (a restore, an API write) is applied for everyone. Before that, the server asks the linked servers for typing still crossing Redis, and which windows they hold, for up to 2 seconds; every window is read-only from then until the change is applied. It keeps the text from just before in the Y map `cwa:outside`. Only windows that typed since the last save are asked, never the admin who made the change. Each person decides: Use theirs changes nothing, and Keep mine puts their text back as an edit. Nobody answering for 2 minutes changes nothing, and a window that closes or is sent away unanswered counts as Use theirs; Use theirs is taken only from a connection that holds that window. While anyone is asked, every window on the text is read-only, the admin who made the change included, and the server takes out typing that arrives anyway; a window that chose Keep mine stays read-only until its text is back.
- The README's "Known limits" lists what this design accepts. Add to it, never silently.

## Touch screens

The formatting buttons go in a panel in `@cwa/nuxt`'s manager bar, never in the floating menus. `buttons.ts` is the one list of buttons for the menus and the panel.

