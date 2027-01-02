# Security

- **A cookie lives only with the connection it came with,** on the server, for as long as that connection is open. It is never cached across requests, logged, or sent anywhere the browser can read it. Cookies are `Secure` and `HttpOnly`.
- **Every edit is someone's.** The server takes a connection's edits and carets only under the IDs that connection owns.
- **Access is checked when someone joins, and again while they stay.** Someone refused is disconnected, and their unsaved changes are taken back out.
- Security findings stay out of commits, the changelog, the README and issues until the fix is released.
