# Co-editing

- **One shared text per field,** named by the component's published IRI and the field. Its draft and published versions are only where its saves go.
- **Typing merges** with Yjs and never conflicts.
- **Every change that replaces text runs one process:** lock every window on the text, save, do the work, unlock with a notice. Publish, Delete, Restore, Keep mine and a change from outside all run it. The lock lasts only while the work runs.
- **A conflict shows only to someone whose unsaved changes were removed,** words or formatting alike, checked at the unlock and after a reconnect. Whoever made the change sees none.
- **The conflict offers three things.** Keep mine is one more change: your version replaces the text, and anyone it removes unsaved changes from gets a conflict. Use theirs changes nothing. Copy copies your version.
- **Only the person deciding waits;** everyone else carries on typing.
- **Nobody's unsaved changes are lost without being shown.** Server crashes are the only accepted exception, and each goes in the README's Known limits.
- The README's Known limits list what this design accepts. Add to it, never silently.
