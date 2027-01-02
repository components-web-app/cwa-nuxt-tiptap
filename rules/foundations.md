# Foundations

We build on the shoulders of giants: Yjs, TipTap, Hocuspocus, Nuxt and `@cwa/nuxt` are well-established, and their developers' approaches come first. Before building anything, read how they already do it, and use theirs as they document it. Build only what none of them does, in their style and ours.

| Library | Already does, so we don't rebuild it |
|---|---|
| [Yjs](https://docs.yjs.dev) | Merging typing, Undo of your own typing (`UndoManager`), who wrote each change, snapshots |
| [y-tiptap](https://github.com/ueberdosis/y-tiptap) | Binding the editor to the shared text, replacing it with new HTML (`updateYFragment`) |
| [TipTap](https://tiptap.dev/docs) | The schema and extensions, `Collaboration`, `CollaborationCaret`, `BubbleMenu` and `FloatingMenu` |
| [Hocuspocus server](https://tiptap.dev/docs/hocuspocus) | Authenticating connections, loading and storing documents with a debounce, stateless messages, connection context |
| [Hocuspocus Redis extension](https://tiptap.dev/docs/hocuspocus/server/extensions/redis) | Keeping every server's copy in step, awareness and stateless messages across servers, the store lock |
| [Hocuspocus provider](https://tiptap.dev/docs/hocuspocus/provider/introduction) | One socket for many texts, reconnecting, holding and sending changes the server hasn't got, sync status |
| [Nuxt](https://nuxt.com/docs) and Nitro | Registering components, imports, plugins and routes; WebSockets; runtime config |
| [`@cwa/nuxt`](https://github.com/components-web-app/cwa-nuxt-module) | Signing in, field saving states (`useCwaFieldSaver`), the conflict popover, the admin actions and their events |
