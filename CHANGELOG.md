# Changelog

Changes to `@cwa/nuxt-tiptap`, newest first. The release job publishes a version's section as its GitHub release notes.

## [0.1.0-alpha.6] - 2026-12-21

### Fixed

- While people edit a text together, saved HTML never goes back into it, so neither loses what they typed; a change made outside their windows is overwritten [#8](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/8)

### Known issues

- When a second window opens a text that someone else is typing in, words typed just before can sometimes appear twice.
- While two people edit a text together, a change made outside their windows, such as by the API, an AI tool or a restore from another page, is overwritten by their next save, and no message says so.
- History keeps the overwritten version, except a plain API change made with the same person's login, which merges with a save made within 15 minutes.

## [0.1.0-alpha.5] - 2026-12-21

### Changed

- Links no longer get `nofollow`: only a link that opens in a new tab gets a `rel`, the `noopener noreferrer` the API adds, and a link keeps any `rel` it had [#7](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/7)
- Text that ends in a heading or a list no longer gets an empty paragraph after it [#7](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/7)

### Fixed

- "Use theirs / Keep mine" no longer stays on screen when another admin saves just after you open the page [#7](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/7)

## [0.1.0-alpha.4] - 2026-12-20

### Changed

- Needs `@cwa/nuxt` 2.0.0-alpha.69 or later [#5](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/5)
- While an earlier version of a component is viewed, its text is shown without the editor, and never reaches the text others are editing [#5](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/5)

### Fixed

- A restored version reaches everyone editing the text, including a window that saved the same text earlier [#5](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/5)
- Another admin's save of a live component no longer undoes what they typed just after it [#5](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/5)

## [0.1.0-alpha.3] - 2026-12-19

### Added

- On a touch screen the text buttons are in the manager bar, with views for text style, links and languages, instead of menus over the text [#4](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/4)

### Changed

- Needs `@cwa/nuxt` 2.0.0-alpha.62 or later [#4](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/4)

### Fixed

- A letter typed just as the editor takes over is no longer lost, and text typed in that moment is saved [#4](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/4)

## [0.1.0-alpha.2] - 2026-12-19

### Fixed

- Keys pressed just after clicking into text are typed there once the editor is ready, instead of being lost [#3](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/3)
- In a component with two text fields, the one you clicked keeps the focus [#3](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/3)

## [0.1.0-alpha.1] - 2026-12-18

### Added

- `<CwaHtmlField>` shows a component's HTML to visitors and swaps in the TipTap editor in edit mode, for any field [#1](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/1)
- `<CwaTipTapEditor>` and `useCwaHtmlField` let a site build its own component around the editor [#1](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/1)
- Admins editing the same text see each other's typing and cursors live [#1](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/1)
- `app/tiptap.config.ts` adds a site's own TipTap extensions and changes the HTML before it is saved [#1](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/1)
