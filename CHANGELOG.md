# Changelog

Changes to `@cwa/nuxt-tiptap`, newest first. The release job publishes a version's section as its GitHub release notes.

## Unreleased

### Fixed
- Every second edit after a publish could no longer connect [#19](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/19)
- On a site run on several servers, Publish waits for the other servers' typing to save [#19](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/19)
- Keys typed while the editor moves on to another version's text are kept, with the focus and caret [#19](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/19)
- Someone who only erased is asked about a change from outside, and Keep mine puts their erasure back [#19](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/19)
- Typing whose save was refused no longer comes back from the saved state after a restart [#19](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/19)
- On a site run on several servers, a change from outside asks the people on a server Redis couldn't reach once it hears of it, with each server's people keeping their own text [#19](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/19)
- On a site run on several servers, a window that left another server during a change from outside is no longer left asked [#19](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/19)
- A window whose text the server closes as forbidden, as for a message too large, now goes read-only and says so [#19](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/19)
- On a site run on several servers, a server that stops no longer leaves its typing, saves and locks on the others until the text closes [#19](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/19)
- On a site run on several servers, a question about a change from outside stays open for its 2 minutes when the server that asked it stops or loses Redis [#19](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/19)
- On a site run on several servers, two servers missing the same records no longer ask each other for them without end [#19](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/19)
- A Publish's save no longer brings back locks other windows had released [#19](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/19)
- A window that leaves while a change from outside is written is no longer asked about it, which kept every window read-only for 2 minutes [#19](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/19)
- Typing into a draft as it is deleted goes into the published version, never the deleted draft [#19](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/19)
- After Use theirs, the text no longer shows typing waiting to save, and Publish no longer asks the site's server to save it first [#19](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/19)
- Keys typed while another window publishes, deletes or adds are kept and typed in once it ends [#19](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/19)
- Undo and redo can no longer change a text while it is locked [#19](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/19)
- A save is never sent without the version last read, so it can never write over someone else's save [#19](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/19)
- Two servers opening a never-edited text at the same moment both load it, though the API answers the second with a 500 [#19](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/19)
- A heading id, `lang` or `dir` is stored only if the editor would read it from HTML [#19](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/19)
- A window asking the server to read a text again many times costs one more read at a time, at most one a second [#19](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/19)
- The menus' formatting buttons say whether they are on, with `aria-pressed` [#19](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/19)
- A word removed through the API stays removed when the draft is then published [#19](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/19)
- A lock or a question about a change from outside is never saved with the text, so neither can outlast a reload or a server restart [#19](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/19)
- Keep mine is taken only from a window that was asked, and an answer or a window closing counts only for that person's own windows [#19](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/19)
- After a change from outside, a window can type again only once the changed text has reached it [#19](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/19)
- Kept keys go in where they were typed: the arrow keys wait during a Publish, Delete or Add, and a forward Delete is kept too [#19](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/19)
- An editor closed during its own Publish, Delete or Add stops listening for keys [#19](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/19)
- During a Delete the notice no longer promises that typing goes in afterwards, since the component may be gone [#19](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/19)
- A window asking for its text to be read again is never left waiting when another window that asked at the same time has just closed [#19](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/19)
- Once someone sent away has their typing taken out, other windows no longer show a save as due [#19](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/19)
- A save refused for having no version is reported once, not tried again every 15 seconds [#19](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/19)

### Changed
- Each version of a text is now shared on its own: the first save into the live version moves its windows on to the draft it made [#19](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/19)
- When a draft is published or deleted, anyone with typing not yet saved is asked about it in the live version [#19](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/19)
- `@cwa/nuxt`'s edge releases are accepted, as a peer too, as well as `2.0.0-alpha.88` and later [#19](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/19)
- The notice that a text is locked, or waits for someone's choice, is a bar under the field, no longer a faded line [#19](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/19)
- The site's server keeps its records of a text apart from the text, by version rather than by HTML, in a new state format; linked servers share them on a second Redis channel [#19](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/19)
- A publish of the draft as it was a save or more before is taken as a change from outside; the API publishes only the latest save [#19](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/19)
- The README's Known limits says that with `@cwa/nuxt` 2.0.0-beta.1 and earlier a text is read-only after "Permanently delete draft" until it is clicked again [#19](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/19)
- The README's Known limits says that a word typed in the instant before signing out can be saved with someone else's save made in that instant [#19](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/19)

## [0.1.0-alpha.11] - 2026-12-23

### Fixed

- A Publish, Delete or Add whose editor is let go of the text, or unmounted, while it runs still releases the text when it ends [#17](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/17)
- A text opened again after it unloaded is never held read-only by a hold saved in its state [#17](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/17)
- A hold past its 30 seconds never makes a window read-only, even if no server took it out [#17](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/17)
- Permanently deleting a draft asks nobody whether to keep its text, so every window can edit the published version at once [#17](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/17)
- A text opened again is never read-only from a question saved in its state that no open window can answer [#17](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/17)

## [0.1.0-alpha.10] - 2026-12-23

### Fixed

- After "Permanently delete draft" on a text that had been published before, the deleted draft's text could come back when the site's server opened the text again, and be saved into the next draft. It never comes back now [#16](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/16)

### Changed

- The README says that the Publish, Delete and Add locks and the failed-save toast need `@cwa/nuxt` alpha.89 or later [#15](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/15)
- The README's Known limits says that an edit to the published version of a component with a draft isn't carried into the draft [#15](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/15)

## [0.1.0-alpha.9] - 2026-12-23

The last alpha before the beta.

### Fixed

- A save still in flight when the editor is deselected, switched or unmounted is still heard: its new draft is stored in the page, and a failure shows with a working Retry [#14](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/14)
- Publish, Delete and Add make the text read-only in every window while they run, showing why, keeping the caret and every word typed (with `@cwa/nuxt` alpha.89) [#14](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/14)
- Publish waits for its own save, and for unsaved typing in other windows [#14](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/14)
- Every window is read-only while a change from outside is applied or someone is asked about it, and until Keep mine has landed; an unanswered question closes after 2 minutes, or as soon as the asked window closes [#14](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/14)
- After "Permanently delete draft", the editor shows the live text read-only until the site's server catches up, then is editable again with no false error, and the first click into it places the caret [#14](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/14)
- A save that fails while the API is down, or goes unanswered for 10 seconds after deselecting, shows as failed with a Retry that saves it once the API is back [#14](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/14)
- Someone refused mid-save keeps what that save stored [#14](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/14)
- Typing after a Publish is never wiped by the published text: the site's server always knows its own published save, also when linked servers saved the next draft, and the editor no longer asks it to read the text again just because the page moved between draft and live [#14](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/14)
- With linked servers, Publish waits for a save another server is making and sends its version, so it is never refused as out of date [#14](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/14)
- A save a window shows as saving always ends: by its answer, once a newer version is stored, or as failed after 15 seconds [#14](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/14)
- Retry on a failed save works after the editor has closed, from `@cwa/nuxt` alpha.89's toast [#14](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/14)

### Changed

- Vue 3.5.48 [#14](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/14)

### Known issues

- Two people editing the same spot in the same instant can garble a word.
- On a site run on several servers, a server that crashes in the instant after sending typing to the others, just as a restore lands, can lose that typing.
- Someone refused has what they typed since the last save taken back out. With `@cwa/nuxt` alpha.89, signing out saves first.
- Typing left unsaved by an admin who leaves while the API is down is kept for 10 minutes for them to come back, then lost with a warning.
- A single change over 1 MB, such as a very large paste, is refused.
- A text stays locked for at most 30 seconds if a window's Publish, Delete or Add never ends, and for at most 2 minutes if someone asked about a change from outside never answers.

## [0.1.0-alpha.8] - 2026-12-22

The beta release candidate: the same code is to become 0.1.0-beta.1, needing `@cwa/nuxt` 2.0.0-beta.1.

### Fixed

- The site's server refuses a window's message over 1 MB [#12](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/12)
- A save the API refuses as too large is reported failed once, not tried again [#12](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/12)
- A linked server ignores a catch-up message it cannot read [#12](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/12)
- A text whose last typist left with typing unsaved stays loaded, holding no cookie, for 10 minutes so they can come back and save it, and a refused refresh or keep no longer leaves an unhandled rejection [#12](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/12)

### Changed

- The editor is split into small parts, with no change to what it does [#10](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/10)
- Joins are limited by failed joins per address, counted by the connection's own address when no proxy sets one, with no ban and no console line unless the collaboration log is on [#12](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/12)
- Needs `@cwa/nuxt` 2.0.0-alpha.88 or later, whose server fetches send the cookie only to the API [#11](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/11)
- A save goes out only with the cookie of someone connected who typed it, and the server holds a cookie only while its connection is open [#12](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/12)

### Known issues

- Two people editing the same spot in the same instant can garble a word: one erasing a word while the other types right beside it, or one turning a paragraph into a heading while the other types in it.
- On a site run on several servers, a server that crashes in the instant after sending typing to the others, just as a restore lands, can lose that typing.
- Someone signed out or refused has what they typed since the last save taken back out, so a word typed in the second before signing out can go.
- Typing left unsaved by an admin who leaves while the API is down is kept for 10 minutes for them to come back; after that it is lost, with a warning naming the text.
- A single change over 1 MB, such as a very large paste, is refused.

## [0.1.0-alpha.7] - 2026-12-22

Co-editing now runs on Hocuspocus inside the site's own Nuxt server, linked through Redis when the site runs on several servers. This release replaces 0.1.0-alpha.6, which was never published. It is the beta release candidate.

### Changed

- A change from outside applied by a server loading the text fresh, as when the restorer's own editor closed for History, now asks the windows on linked servers that typed since the last save, and Keep mine puts their words back. [#9](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/9)
- A publish that copies the draft as it was a save or two before, as when it crosses a save, is no longer taken as a change from outside, so no word typed since is lost. [#9](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/9)
- While the save bar asks whether to keep a text that a change from outside replaced, the text is read-only, so no word is typed into a version that may be dropped. [#9](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/9)
- Needs `@cwa/nuxt` 2.0.0-alpha.87 or later, for `useCwaFieldSaver` with its conflict prompt and Retry for a failed Keep mine, following the selection to live when someone else publishes the draft, `CwaRuntimeConfig`, and `createCwaServerFetch` from `@cwa/nuxt/server`, which reaches an API under a path itself. [#9](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/9)
- Admins edit a text together through the site's own server with Hocuspocus, which holds and saves each shared text; the browser-to-browser sync is gone. [#9](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/9)
- Publish waits for the site's server to save each open text. [#9](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/9)
- Signing out closes the co-editing connection and leaves each text read-only. [#9](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/9)
- A site with several servers links them through Redis when `NUXT_CWA_REDIS_URL` is set (password in it or in `NUXT_CWA_REDIS_PASSWORD`), so typing crosses between servers at once; while Redis is away each server carries on and saves still merge. [#9](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/9)
- `NUXT_CWA_COLLABORATION_LOG=true` logs one line per connection, save and Redis change on each server, with no cookies or text. [#9](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/9)
- Each text shows as saving as soon as the site's server starts to save it. [#9](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/9)
- Co-editing works on a site served under an `app.baseURL` such as `/sub/`. [#9](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/9)
- Hardening of the co-editing connection, including more frequent access checks. [#9](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/9)
- Each text is shared by the host it was opened on, so sites served by one Nuxt server never share one, and a Nitro plugin can add headers to the server's API calls for a site with the `cwa:collaboration:request` hook. [#9](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/9)
- Another window's caret is named as you see that person: their name once presence knows them, or "You (other window)" for your own other windows. [#9](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/9)
- The site's server saves a change made elsewhere as somebody still editing the text; with nobody there, the save waits for the next person to join rather than showing as failed. [#9](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/9)
- Only the site's server's saves count as an admin being active, not its reads and checks. [#9](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/9)
- A text right after a Publish stays shared when its first save makes a draft; it is edited alone beside a draft only when the published version is chosen while the draft is there. [#9](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/9)
- A change stored from outside, such as a restore, is applied to the shared text for every window. Whoever typed since the last save is asked, with `@cwa/nuxt`'s own prompt, to keep theirs or use the new version; the admin who made the change is not asked. A publish or a save of the text's own is never such a change. Before applying it, a server takes in, for up to 2 s, what the site's other linked servers hold of the text. [#9](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/9)
- The first window to edit a published text keeps showing its saves (saving, then saved) after its first save makes the draft, rather than staying on "Saving…". [#9](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/9)
- On a site with several servers, a publish or a change made outside the editor no longer removes words typed since, when one server last knew an older or deleted version of the text. [#9](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/9)
- A save the API refuses as invalid is logged once with the reason and tried again only with the usual backoff. [#9](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/9)
- Editing a text while its draft appears or is published keeps the same editor, its focus and its typing; the published version is edited on its own whenever an admin chose to edit it, also in a window that saved the draft. [#9](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/9)
- A text the site's server no longer lets someone edit, as once they have signed out elsewhere, goes read-only and says so until they sign in again. [#9](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/9)
- The site's server makes its Hocuspocus, and connects to Redis, only when the first editor connects, so a server no editor uses, or a build, pays nothing for it. [#9](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/9)
- A server that stops before it can save a text, as while the API is down or too slow, still exits within Nitro's shutdown time and warns naming each text whose typing it did not save. [#9](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/9)

- The build warns when its Nitro preset runs no long-running server, as co-editing needs one; the README lists the co-editing environment variables. [#9](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/9)

### Fixed

- Other modules can compile `.vue` files in the server build: only a `.vue` file imported from `tiptap.config` stops it. [#9](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/9)
- `NUXT_CWA_COLLABORATION_LOG=1` turns the collaboration log on, as `true` does. [#9](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/9)
- The `cwa:collaboration:request` hook is typed in a site's own server plugins. [#9](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/9)
- A text with nothing unsaved unloads once everyone has left, also after another linked server saved it, instead of staying in memory until someone opens it again, and a server stopping no longer names it as unsaved. [#9](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/9)
- With servers linked by Redis, a server counts as unsaved only what its own windows typed: a text whose last window closed there unloads as soon as a linked server's save holds that typing, and a server stopping no longer names a text another server's windows are typing in. [#9](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/9)
- An admin the site's server refuses, such as after signing out in another tab, sees the text go read-only at once instead of about 30 seconds later. [#9](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/9)

### Known issues

- Two people editing the same spot in the same instant can garble a word: one erasing a word while the other types right beside it, or one turning a paragraph into a heading while the other types in it.
- On a site run on several servers, a server that crashes in the instant after sending typing to the others, just as a restore lands, can lose that typing.
- Someone signed out in another tab can have the words they type in the next couple of seconds saved; signed out in another browser, or with their access removed, for up to about 15 seconds, until the server's next check refuses them.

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
