# CLAUDE.md

`@cwa/nuxt-tiptap`: the TipTap rich-text editor for CWA sites, with live co-editing over `@cwa/nuxt`. `PROPOSAL.md` is the plan; keep it current until it is built, then fold its rules into this file and delete it.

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
