# Code

- Every file in `src/` (not specs) starts with one short line naming its job. A file whose job needs more than a line does more than one job: split it.
- No narrative comments, in code or specs. The name carries the why. Directives and licence headers stay.
- At most one inline callback per statement.
- Simple code over clever code. Don't write code for timings that don't matter to one or two editors who talk to each other, unless it loses someone's work or breaks security.
- No backward compatibility during the alpha and beta.
- Only the public API of `@cwa/nuxt`: `#imports`, `#cwa/composables/*` and its components. Needing anything else is a change to propose there.
- Dependencies at their latest, except `typescript` on 6 and `vue-tsc` at 3.3.11.

## Traps

- Tailwind in an app doesn't scan `node_modules`, so the package ships plain CSS, never utility classes.
- Two copies of `yjs` or ProseMirror in one app break the editor.
- Visitors never load or prefetch the editor.
- The root `nuxt.config.ts` is for `nuxt-module-build prepare` only. Specs run in `playground/`.
