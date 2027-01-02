# Structure

- Each side has one entry class, built once: `CoEditing` in the browser, `CollaborationServer` on the server. It constructs every service and passes each its dependencies through the constructor, so its constructor is the whole dependency graph.
- A service is a class in its own folder. Its helpers and sub-services sit in that folder, and nothing outside the folder imports them.
- Members are `private` unless another service uses them; those are marked `/** @internal */`.
- A site gets only what `src/module.ts` registers: `<CwaHtmlField>`, `useCwaHtmlField`, `<CwaTipTapEditor>`, `defineCwaTipTapConfig` and the server routes. Nothing else is importable.
- A site extends the editor in two places only: its `app/tiptap.config.ts` (extensions and `toStoredHtml`), and the `html-field/` contract for another editor.
- `html-field/` and `co-editing/` never import TipTap or ProseMirror.
- Share behaviour, never copy it. Two services needing the same thing means it belongs in one of them, or in a service of its own.
- A new folder or service goes in the README's tree in the same change.
