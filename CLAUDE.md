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
| `co-editing/` | The browser side of a shared text: its name, the tab's one WebSocket with each window's unsaved words per person and text, its editor IDs, its server's saves, the conflict prompt, its copies of a doc (`copy.ts`), and the one place delete sets are combined (`delete-sets.ts`) |
| `tiptap/` | `<CwaTipTapEditor>`, the extensions, the menus, the popovers and the touch panel |
| `server/` | The site's own Hocuspocus. `hooks/` lets windows in and out, `access/` decides who may connect and issues editor IDs, `relay/` holds each server's windows on a text, `owner/` is the one server that saves a text: its term, its loads and who typed since a save, `operations/` runs Publish, Restore and the rest through one pipeline, `saving/` is the one way writes reach the API (`api-writes.ts`) and holds each relay's typists, `linking/` links servers through Redis, `text/` turns HTML into a shared document and back, makes the server's copies, and is the one way state goes into a live room (`room-entry.ts`) |

A site's own extensions and `toStoredHtml` go in `app/tiptap.config.ts`. Only the editor and the server import it. The server uses the editor's extensions, so both read and write HTML alike.

## Co-editing rules

- **One text per field,** named by the published IRI, the field and a generation that changes only when its history is rebuilt. Its draft and published versions are only where its saves go: the first save into a published version makes the draft, and a Publish never moves a window. A component not added yet, and the live version shown beside a draft, are edited alone through the model.
- **Only the text's owner saves it:** one server at a time, holding a Redis lease with a term. Each save is one write to the API of the HTML and its signed shared state together, with `If-Match`, only with the cookie of someone connected who typed since the last save, never retried as another. It reports saving, saved and failed to `useCwaFieldSaver`; Publish waits for that save, or 10 seconds.
- **A cookie is held only while its connection is open,** never cached across requests and never sent anywhere the browser can read it: someone leaving with typing unsaved is saved as at once, and someone refused has their unsaved typing taken back out.
- **Every edit is someone's.** The server issues each window's editor IDs, signed with `NUXT_CWA_COLLABORATION_SECRET` for the person and the text, and takes from a window only edits and carets under its own IDs. Without the secret, co-editing doesn't start.
- **Every op runs one pipeline:** lock every window on the text, wait up to 2 seconds for typing still crossing Redis, save everyone's latest typing, do the one piece of work, then unlock with the new base and a notice. Publish, Delete, Restore, a refusal and a change from outside all go through it. Keep mine is the exception: it is the window's own typing, with no lock and no op. A relay passes an op's messages on in the order it heard them, and a change from outside that didn't go in is tried again.
- **A publish, or a save of the text's own, is never a change from outside.**
- **Nobody's unsaved words are lost without being shown.** A window's words stay its own until a save holds them, across every rejoin. Anyone whose unsaved words an op removes gets the module's conflict popover: Keep mine puts the window's own lost words back onto the text as it is, as its own typing, Use theirs changes nothing, Copy copies. The exception is someone who leaves before their words reach the server.
- **A Delete never brings its draft back:** keys someone holds through another person's Delete go to the conflict popover, and only Keep mine makes the draft again.
- **Rooms keep deleted content** (`gc: false`). A history over 1 MB is rebuilt from the saved HTML only on a load after nobody had the text open.
- **A site on several Nuxt servers links them through Redis,** one that never evicts keys, with the same secret on every server.
- The README's "Known limits" lists what this design accepts. Add to it, never silently.

## Touch screens

The formatting buttons go in a panel in `@cwa/nuxt`'s manager bar, never in the floating menus. `buttons.ts` is the one list of buttons for the menus and the panel.

