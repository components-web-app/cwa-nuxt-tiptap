# Changelog

Changes to `@cwa/nuxt-tiptap`, newest first. The release job publishes a version's section as its GitHub release notes.

## Unreleased

### Changed

- Keep mine puts back only your own words the change removed, as your own typing, into the text as it is now: nothing others typed since is replaced, it takes no lock, and others see no "kept their version" notice. When the words can't go back in where you typed them, the message offers Use theirs and Copy only, saying to copy them ([TBD](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/TBD)).
- A Restore or change from outside takes out words not saved yet whole, instead of keeping the letters they share with the new text, so Keep mine puts them back whole ([TBD](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/TBD)).
- After a rejoin the server didn't greet within 20 seconds, words of yours gone from the text are offered to copy, not to keep ([TBD](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/TBD)).

### Fixed

- Keep mine no longer puts back words of yours that someone else erased or moved while your connection was away, when no Publish, Delete or Restore ran meanwhile ([TBD](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/TBD)).
- A conflict message with nothing Keep mine could put back offers Use theirs and Copy only, instead of a Keep mine that changed nothing ([TBD](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/TBD)).
- A take-out that fails is logged and tried again at the person's next check, instead of being left as an unhandled rejection ([#72](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/72)).
- A window's slower rejoins each wait up to half as long again, by a draw of its own, so the editors on a server that closed them together don't all ask again at the same moment ([#72](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/72)).
- A join the API can't answer for, or from an address turned away for now, logs its real cause in the collaboration log as `join-failed`, where it was logged as Redis lost ([#72](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/72)).
- The collaboration log's `opened`, `closed` and `join-lost` lines name their window by the same short tag as its `ended` and `dropped` lines ([#72](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/72)).
- A Keep mine whose lock comes only after your window gave up on it, once its message was back saying your version wasn't kept, no longer puts your old words in anyway: it changes nothing ([#60](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/60)).
- Keep mine after someone else's Delete, chosen after your connection came back while its message was open, running or waiting to be shown again, puts in your own words instead of being refused ([#60](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/60)).
- Keep mine after someone else's Delete puts in only your own words, whether your window stayed connected or saw the Delete on rejoining, so the deleted draft never comes back and words others typed since stay; when some of them can't go in as typed, the message offers Use theirs and Copy only. A Delete from another tab or browser counts as someone else's, even when it is yours; after a Delete from the same tab, Keep mine puts back your whole text, which makes the draft again ([#60](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/60)).
- After someone else's Delete, a window that stayed connected is never offered Keep mine of its whole text, and keys it held through a Delete that removed none of its words are shown in the message rather than lost ([#60](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/60)).
- Closing a Use theirs and Copy message after you were refused, or while the server can't be reached, leaves the field saying so rather than saved ([#60](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/60)).
- A Delete the module refused, or whose first write may not have landed, is stored as not run, so a text opened again later never treats it as run; a refused write of that is tried once more, and logged if it still fails ([#60](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/60)).
- A Delete whose window reports it failed after the draft had gone is still treated as run ([#60](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/60)).
- Refused Deletes no longer push the Deletes that ran out of what a text remembers ([#60](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/60)).
- Words typed just before a Delete whose end the window missed are shown in the conflict message, rather than going into the live text or being lost without one ([#60](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/60)).
- A deploy or a takeover between a Delete and a rejoin no longer lets Keep mine bring the deleted draft back: the next server still knows of the Delete ([#60](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/60)).
- Keep mine sends its words without their history, so a long-edited text is no longer refused as over 1 MB ([#60](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/60)).
- A conflict message that waited while a Keep mine settled, offering only Use theirs and Copy, says so in the field's status too, as one whose words can't go back in does, instead of leaving a Keep mine in the module's conflict popover that only showed it again ([#60](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/60)).

## [0.1.0-beta.2] - 2026-12-31

### Fixed

- After Keep mine puts back the keys held through someone else's Delete, or the words a change took out, the caret is after them, so the next keys go on from there instead of in front of them, unless you moved the caret while it ran ([#71](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/71)).
- Keys typed straight after Keep mine, even while it waits behind another change, go in once it is done, instead of being replaced by it or bringing the conflict message back with the text left read-only; the text reads as locked meanwhile, and a Keep mine the server doesn't start in time is never run late: within about 10 seconds the message comes back saying your version wasn't kept, with those keys going in once you choose again ([#69](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/69)).
- A field whose "can't be reached" or refused message clears goes straight to pending while typing waits, or saving while a save is out, and no longer counts a save still out as done before it lands ([#68](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/68)).
- Keep mine and Use theirs on the conflict message shown when a text rejoins after its server was away give the focus back to the text at its caret, so keys typed straight after go in instead of being lost ([#67](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/67)).
- A site on one server without Redis no longer leaves a text on "Waiting for the server…" after a restart, losing the keys typed meanwhile: the server takes the text again at once above the term its saves were made with ([#66](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/66)).
- A text whose server lost what it kept in Redis no longer stays on "Waiting for the server…" until everyone leaves it: the server takes the text again at once ([#65](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/65)).
- The README's Known limits says that leaving the page just before a change made outside the editor can lose words not saved yet, as during a Publish or Restore ([#65](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/65)).
- Words a rejoin finds an op removed while another conflict message is open, with keys held meanwhile, are shown in the next conflict message once that one closes, instead of being dropped unseen, with only Copy and Use theirs if Keep mine was chosen on the first, and keys held for a text are never typed into another one the field moved to ([#63](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/63)).
- The collaboration log names the window each `ended` and `dropped` line is about by a short tag, so two windows' lines can be told apart ([#63](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/63)).
- A text whose server never greets it after joining joins again within 20 seconds, and keys typed meanwhile are kept, never swallowed unseen ([#63](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/63)).
- A slow or failing API no longer locks an editor out of a text for good: they join again once the API answers, and a text they are refused says so in the editor ([#61](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/61)).
- Keys typed straight after a click that selects a text's component are kept for the text through End, Home or the arrow keys pressed before it is ready, instead of going to the page ([#59](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/59)).
- On a site with several servers, a window joining a server still waiting for part of someone else's typing from another one is no longer turned away, and shown the conflict message, on every try until that part arrives: a window keeps nothing it can't place yet ([#54](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/54)).
- Once a save holds everything someone typed, the next save of others' words or an op's change is no longer made with their sign-in, even when the save took its text before the server heard they had typed ([#54](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/54)).
- A window whose words were all saved by the time it rejoined is told so at once instead of after up to 8 seconds, and the words it typed since that a save holds stay in the text if its person is refused ([#54](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/54)).
- Typing not yet sent when a field remounts or is selected again merges into the text once it rejoins, instead of opening a conflict message, and words a save already holds stay in the text when someone is refused after rejoining ([#54](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/54)).
- Typing as a window's connection comes back, with every word saved, no longer opens a conflict message, and keys pressed before the text was ready go in when the editor is rebuilt as the window rejoins ([#54](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/54)).
- F6 to the manager bar, like a click or Tab, moves away from a text taken off the page, which then leaves the focus where it went ([#54](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/54)).
- A text stays co-edited, with its editor, its caret and its focus, when the first save after a Publish with Edit live version on makes its draft ([#55](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/55)).
- A text taken off the page and put back within 2 s, as a site does when its own Publish moves it from the draft to the live version, keeps the keys held for it and those pressed meanwhile, types them once each at its caret, and takes the focus back unless it moved to another field ([#55](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/55)).
- A text off the page while the module's bar takes the empty focus, or put back but not yet editable, keeps the keys pressed meanwhile from the bar and takes the focus back from it, unless you clicked or tabbed elsewhere ([#56](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/56)).
- A `class` or `title` the API stored on a paragraph, heading, list item, link or mark is kept when the text is edited, and none comes in from a paste ([#52](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/52)).
- Keys held while a text is locked go in at the caret where they were pressed when the window rejoins as the lock ends, instead of at the start of the text ([#51](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/51)).
- Keep mine and Use theirs give the focus back to the text at its caret, so keys typed straight after go in without clicking back first; focus moved elsewhere meanwhile stays there ([#50](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/50)).
- A window whose connection drops during its own Delete puts the keys it held into the text, with no conflict message, and no window shows a notice for its own tab's Publish, Delete, Restore or Keep mine, across a rejoin too ([#47](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/47)).
- A window that missed another tab's Delete while it was away shows its held keys with that Delete's notice, even when later ops ran ([#47](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/47)).
- A Publish, Delete or Restore whose window drops after the server says go still finishes, without everyone waiting 30 s ([#47](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/47)).
- A text just put on the page, by a page load or its own Publish, takes a click and the focus before it has joined its shared text, read-only, and types the keys pressed then at the click once it has ([#58](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/58)).
- The arrows and Escape pressed while a text off the page holds the keys for it no longer reach the page control holding the focus meanwhile, such as the module's bar ([#58](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/58)).
- A text deselected before it has joined keeps the keys typed into it until they are in, and shows no formatting menus or text panel until it can apply them ([#58](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/58)).

## [0.1.0-beta.1] - 2026-12-30

### Changed

- Needs `@cwa/nuxt` 2.0.0-beta.3 or later, whose selection follows to the live version when someone else deletes the draft you have selected. History needs the API Components Bundle 2.0.0-beta.5 [#49](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/49)

### Added

- An edge build of `main`, `@cwa/nuxt-tiptap-edge`, published by CI on every push that passes, to try fixes before a release [#34](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/34)

### Fixed

- A text is read-only while its conflict message is open, so keys pressed then are no longer silently refused; the focus moves to the message and the touch panel closes ([#46](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/46)).
- Keys held through someone else's Delete and kept with Keep mine go in before a word someone has since typed where they were pressed, never inside it ([#44](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/44)).
- Typing that ends as a text was stored, such as a word typed then erased, saves only its state, so a published text gets no draft identical to its live version when the API stores HTML in its own form ([#43](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/43)).
- A save or a change from outside that the API only reworded (`<br />`, `&nbsp;`, encoded quotes) no longer cleans the text, writes a second row or shows "Changed outside the editor" ([#43](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/43)).
- Right after a text loads, a refresh or a version moved on with the same text no longer takes unsaved typing out behind the conflict message when the API stores HTML in its own form ([#43](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/43)).
- A Delete, Publish or change from outside whose HTML the API stores in its own form no longer writes that text again, so deleting a draft no longer makes a new draft identical to the live text ([#41](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/41)).
- Keep mine on keys held through someone else's Delete puts only those keys into the text as it is by then, so words others typed since stay ([#41](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/41)).
- Keys pressed while someone else deletes the draft are shown in the conflict message instead of going in, so the draft comes back only if you choose Keep mine ([#40](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/40)).
- Keys held during an operation are kept when a second lock comes before the unlock, as when a reconnect is locked by the same operation ([#40](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/40)).
- Keys typed while a window rejoins its text, such as just after a server restart, stay where they were typed instead of jumping to the end of the line, and keys pressed before the editor is ready go in first and show in the conflict message [#35](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/35)
- A Restore from History after the restorer's editor on the text has closed saves everyone's typing first, rather than arriving as a change from outside [#36](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/36)
- A text deselected during a Publish, Delete or Restore keeps the keys typed meanwhile and shows its notice, such as *Deleted by Sam* [#36](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/36)
- Keep mine keeps the keys typed while the change ran, and its conflict message no longer comes back after it [#36](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/36)
- A click, or a key that moves the caret, made just before another person's change arrives keeps the caret where it was put, rather than typing going in where the caret was before [#37](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/37)
- After Redis restarts, the server whose hold on a text lapsed takes it again at once, so people typing while Redis was away keep their words with no conflict message [#38](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/38)

## [0.1.0-alpha.17] - 2026-12-29

### Fixed

- Keys pressed at once after clicking into a text whose editor was disabled are all kept, in order, where you clicked, also while the server is slow to answer [#33](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/33)

## [0.1.0-alpha.16] - 2026-12-29

### Fixed

- Your other windows on a text are told when you Publish, Delete or Restore from one of them, such as *Deleted by Sam*, rather than changing with no word of why [#32](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/32)
- A field stays editable on the live version after you publish the draft you were editing [#32](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/32)

## [0.1.0-alpha.15] - 2026-12-29

### Added

- Saves name who changed the text, signed, for the API's History (`NUXT_CWA_CONTRIBUTORS_KEY`); needs the API bundle's `dev` at c68750b or later, or its beta.4 [#30](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/30)

### Fixed

- Someone refused after their connection dropped and came back has the words they typed before the drop taken back out too [#30](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/30)
- A refusal whose copy of the text was behind no longer stops other windows joining the text afterwards [#30](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/30)
- A Publish, Delete or Restore asked for without an open editor never starts once its request has closed or timed out [#30](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/30)
- Someone who never heard the end of a Publish, Restore or other change because Redis restarted is shown the unsaved words it removed [#30](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/30)
- Someone whose connection dropped and came back is saved as themselves for the words they typed before the drop [#30](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/30)
- A window whose sign-in becomes someone else's starts from the text, never keeping the first person's unsaved words [#30](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/30)
- A window that comes back after Redis dropped the end of a Publish or other change is no longer kept read-only by it for up to 20 seconds [#30](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/30)
- A server that takes over a text hears a refusal before the changes sent with it [#30](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/30)
- A save with no answer is never sent again as someone else [#30](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/30)
- A server that loses a text mid-save stops at once, never failing with an error or writing after the next owner [#30](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/30)
- A server that loses a text during a Publish or a load changes nothing after the next owner takes it [#30](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/30)
- A Keep mine that has finished is no longer run again when another server takes over the text [#30](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/30)
- Words a Publish, Delete, Restore or change from outside removed are shown, and Keep mine puts them back, even when its edit reached the window before its lock or its lock never came because a newer owner had taken over [#30](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/30)
- A Keep mine whose save meets a change from outside shows the keeper their words again, instead of ending without them [#30](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/30)
- Typing that Redis drops while it reconnects is no longer lost: every window rejoins with its words [#30](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/30)
- After Redis restarts, a server that no longer holds a text stops acting for it at once [#30](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/30)
- Unsaved words an op removed while a window was away are shown when it rejoins, even if a save arrived first [#30](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/30)
- A refresh hint that finds the draft gone while the API can't be read no longer risks stopping the server [#30](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/30)
- A window opening a text can type only once it holds the latest text of the server holding it, so nothing typed lands in a paragraph that was already removed [#30](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/30)
- A Publish, Delete, Restore or Keep mine waits for erases still crossing between servers, not only typing [#30](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/30)
- Someone whose access is taken away while a window of theirs is still coming into the text has nothing more saved from a window of theirs still closing [#30](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/30)
- A server that missed a draft being deleted outside no longer keeps trying to save into it: it goes on from the live version [#30](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/30)
- A draft deleted outside the editor, found when an op's first save or the read after an unsaved op reaches it, no longer closes every window as if the component itself were gone: the text goes on from the live version [#30](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/30)
- Someone whose access is taken away, as they come back to the text or ask to edit it again, on any server, has nothing more saved from a window of theirs still closing: its unsaved typing is taken out, and a save of it already on its way keeps their words only if it stored them [#30](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/30)
- Someone whose access is taken away while a Publish, Delete, Restore or Keep mine is starting has their unsaved typing taken out before it saves, so it never saves or publishes their words [#30](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/30)
- Taking a refused person's typing back out after another change no longer brings back words that change removed [#30](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/30)
- A refused person's Keep mine no longer puts their words back [#30](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/30)
- Only the people whose unsaved words a refusal during a Publish, Restore or Keep mine took out are shown the conflict message [#30](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/30)
- A save that a Publish, Restore or other change gave up waiting for never writes later over a change made after it [#30](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/30)
- A save never writes over a change from outside that arrived while it was being sent [#30](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/30)
- Someone whose words a Publish, Restore or other change didn't touch is no longer asked to keep them [#30](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/30)
- A server left holding a text after Redis restarted stops as soon as it hears a newer one, and the next server to take the text is listened to by every server, so typing there is saved [#30](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/30)
- A late, out-of-date lock no longer ends a Publish, Restore or Keep mine's lock early, so nobody's typing is lost mid-change [#30](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/30)
- A save still waiting on the API when a change from outside or another op moves the text on is never sent again over that change; the typing is saved again from the text as it now is [#30](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/30)
- A save asked just before a Publish, Restore or change from outside starts waits until it ends, so it never writes the text as it was over the change [#30](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/30)
- A Restore whose draft is deleted outside the editor meanwhile shows everyone the text as it now is, with *Changed outside the editor* [#30](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/30)
- A Publish that fails no longer leaves the text's history holding a rebuilt copy under the room's name [#30](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/30)
- A save whose first try lands late is never shown as saved for words typed after it; those words are saved over it [#30](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/30)
- A draft discarded outside the editor is shown to everyone editing it as a change from outside, never quietly written back [#30](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/30)
- Deleting a draft while its server stops can no longer bring the draft's words back as typing [#30](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/30)
- Someone whose access is taken away while a window of theirs is closing has nothing of theirs saved from it [#30](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/30)
- Typing left unsaved when a change from outside or an op only let saves go again is saved at once, without waiting for more typing [#30](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/30)
- A save whose answer was lost while the text changed outside is no longer taken as refused, so its op never leaves the saved state ahead of the room [#30](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/30)
- Typing on another server after the component was deleted is told it is gone, rather than every save through that server failing [#30](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/30)
- A window that missed an op's unlock and then rejoined shows the unsaved words that op removed in the conflict message [#30](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/30)
- What windows send while a server takes over a text is no longer lost, so a leaver's last words are saved [#30](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/30)
- A Publish, Restore or Delete draft whose answer from the admin's window is lost is stopped, and if the change went in anyway everyone is shown it as a change from outside [#30](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/30)
- A Publish or Restore that unlocks after another server took the text over now shows anyone whose unsaved words it removed the conflict message [#30](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/30)
- A change made outside the editor that also made a draft is read from the draft, so no one's saved words come back after it [#30](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/30)
- Keep mine chosen before another change reached that window fails, even when something that changed nothing ran after that change [#30](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/30)
- A Publish, Restore or Keep mine whose saved state failed to write is never saved over a later change [#30](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/30)
- Two servers opening a text for the first time at once no longer leave its owner standing down when the first save of its state landed but its answer was lost [#30](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/30)
- Words you haven't saved yet are never shown to someone else who signed in on the same browser in another tab [#30](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/30)
- A save another server makes for you is never started after the server that asked stopped waiting, so it can't land unseen [#30](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/30)
- A window joining a text just as the server lets it go is joined properly, never to a text nobody listens on [#30](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/30)
- Words you haven't saved yet come back after a Publish rebuilds the field or Edit live is turned off and on, and never to someone else signing in on that tab [#30](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/30)
- A window opening a draft whose saved state the API failed to return reads it again, rather than loading the published version's text in its place [#30](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/30)
- What a window sends while its join is still being checked is no longer lost [#30](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/30)
- A Publish or Restore that ends as soon as it starts no longer locks the windows for 30 seconds afterwards [#30](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/30)
- A text someone opens just as the server lets it go is kept for them [#30](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/30)
- A server whose claim to a text got no answer from Redis no longer leaves that text with no owner for 15 seconds [#30](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/30)
- A Publish, Restore or other change that fails before its turn no longer leaves every window read-only for 30 seconds [#30](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/30)
- A save never goes out with the cookie of someone whose connection closed while the server checked their access [#30](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/30)
- Words you typed that aren't saved yet stay yours after the conflict message, **Use theirs**, a join the server wouldn't take, or being signed in again after a refusal, so a later Restore or other change that removes them shows you the message again [#30](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/30)
- A Restore or other change from outside the editor that a server taking over the text can't apply at once, because another server didn't answer, is tried again with saves waiting, so the next save can no longer write over it [#30](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/30)
- A window whose join to a text gets no answer joins again after 10 seconds, and after 20 is read-only with "The server for this text can't be reached." and Reload, never silently taking typing that goes nowhere [#28](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/28)
- After a deploy or a server restart, what someone typed while it was away goes in with no message when nothing else changed meanwhile [#30](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/30)
- A **Keep mine** chosen before another change reached that window shows its words again, naming that change, rather than undoing it [#30](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/30)
- A window opening a text on a server where nobody else had it open, while a Publish, Restore or other change is running, waits for that change like everyone else, so the change can never take out what it typed unseen [#30](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/30)
- A change from outside the editor that is undone again can no longer come back when the server handling the text loses it mid-change, as on a slow API or a Redis restart [#30](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/30)
- When the API is slow or an answer is lost, the editor's own save is never taken for a change from outside, and a change it gave up on can't later take out words with no message when someone opens the text on another server [#30](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/30)
- After a server restart or a deploy, the caret and selection stay after the same words, and keys typed meanwhile go in there, even when others' words arrived before them [#30](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/30)

### Changed

- Co-editing needs `NUXT_CWA_COLLABORATION_SECRET`, of at least 32 characters and the same on every server of a site, and doesn't start without it [#30](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/30)
- Each field has one shared text across its draft and published versions, so the first save that makes a draft, and a Publish, no longer move or rebuild anyone's editor; the live version shown beside a draft is edited alone [#30](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/30)
- Needs the API Components Bundle 2.0.0-beta.3 or later [#30](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/30)
- A site run on several Nuxt servers must link them with a Redis that never evicts keys (`maxmemory-policy noeviction`), and a server that sees another saving the same text warns, naming `NUXT_CWA_REDIS_URL` [#30](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/30)
- Each editor asks the site's server, with a `POST` to `/_cwa/collaboration/id`, for the ID it types under before it joins a text, so a proxy must pass that route through too, and never cache it [#30](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/30)
- A text whose history passes 1 MB is rebuilt from its saved HTML the next time it is opened after nobody had it open [#30](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/30)

## [0.1.0-alpha.14] - 2026-12-25

### Fixed

- A Restore from History while a draft is open locks and restores the draft, so everyone reaches the restored text with the notice "Restored by X", also when a window's messages are lost [#24](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/24)

### Changed

- The README's Install says what the module and API must be, and how to install the module's edge build until beta.2 [#23](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/23)

## [0.1.0-alpha.13] - 2026-12-25

### Changed

- Co-editing is rebuilt: one server looks after each text and is the only one that saves it, and a Publish, Delete, Restore, Keep mine or change from outside locks the text for a moment, saves everyone's latest typing, does its one piece of work, then reopens every window on the new text with a notice [#21](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/21)
- Needs `@cwa/nuxt` 2.0.0-beta.2 or later, or an `@cwa/nuxt-edge` build, and the API Components Bundle 2.0.0-beta.2 or later: each save stores the text and its shared state together [#21](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/21)
- Publish, Delete and Restore are joined through `@cwa/nuxt`'s events, also when no editor is open on the text [#21](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/21)
- A change from outside no longer holds the text read-only for everyone: only someone whose unsaved words it removes is shown them, with Keep mine, Use theirs and Copy [#21](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/21)
- Each version of a text is shared on its own: the first save into the live version makes its draft and moves its windows there [#21](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/21)
- A proxy must also pass `POST /_cwa/collaboration/op` through [#21](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/21)
- The notice that a text is locked is a bar under the field, no longer a faded line [#21](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/21)
- The README's Known limits are rewritten for the new design [#21](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/21)

### Fixed

- Nobody's unsaved words are lost without being shown, also when someone loses edit access while others type in their words, or a window is cut off during a Publish [#21](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/21)
- A save is never sent without the version last read, so it can never write over someone else's save [#21](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/21)
- Keys pressed while the editor starts, or while a Publish or Restore starts, are kept [#21](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/21)
- A heading id, `lang` or `dir` is stored only if the editor would read it from HTML [#21](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/21)
- The menus' formatting buttons say whether they are on, with `aria-pressed` [#21](https://github.com/components-web-app/cwa-nuxt-tiptap/pull/21)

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
