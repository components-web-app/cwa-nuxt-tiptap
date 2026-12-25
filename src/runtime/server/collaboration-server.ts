// Makes the site's Hocuspocus when the first editor or action needs it, and stops it with the server only if it was made.
import type { Collaboration } from './collaboration'

let made: Promise<Collaboration> | undefined

export function collaborationServer() {
  made ??= import('./collaboration').then(({ createCollaboration }) => createCollaboration())
  return made
}

export async function stopCollaboration() {
  await (await made)?.stop()
}
