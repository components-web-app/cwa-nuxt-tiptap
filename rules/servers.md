# Servers

- **Any server serves anyone.** Hocuspocus's Redis extension keeps every server's copy of a text in step; no server owns a text.
- **Redis down is the server down.** The server refuses joins and closes connections; browsers keep their changes and join again when it is back. One server with no Redis configured runs alone.
- **A server's state is disposable.** A crash loses nothing a browser still holds: browsers send what the server lacks when they join again.
- **A save** runs on a server with a connected person who changed the text since the last save, under the Redis extension's store lock, with that person's cookie and `If-Match`. A refused `If-Match` is a change from outside, unless it was our own save.
- **Rooms keep Yjs's defaults.** No history rebuilds, no deleted-content retention.
