# AGENTS.md

How to work on `@cwa/nuxt-tiptap`, the TipTap rich-text editor for CWA sites. Each rule has its own page; this is the summary. The first rule comes before all the others: build on what the libraries below already do.

| Rules | In short |
|---|---|
| [Foundations](rules/foundations.md) | Build on Yjs, TipTap, Hocuspocus, Nuxt and `@cwa/nuxt`; never recreate what they already do |
| [Structure](rules/structure.md) | One entry class per side builds its services; each service is a class in its own folder; private unless a site needs it |
| [Co-editing](rules/co-editing.md) | Typing merges; only Publish, Delete, Restore, Keep mine and changes from outside cause conflicts; Keep mine is one more change |
| [Servers](rules/servers.md) | Any server serves anyone through Redis; Redis down is server down; the browser holds changes until a save does |
| [Security](rules/security.md) | A cookie lives only with its connection, on the server; edits are taken only under the connection's own IDs |
| [Code](rules/code.md) | One-line file headers, no narrative comments, simple over clever, the public API of `@cwa/nuxt` only |
| [Testing](rules/testing.md) | Tests first, one spec per process, generic over content |
| [Releasing](rules/releasing.md) | A changelog line per change, PRs into `main`, a maintainer approves each release |

The folder structure, with what each folder holds, is in the [README](README.md#how-its-built). Keep it in step with `src/`.
