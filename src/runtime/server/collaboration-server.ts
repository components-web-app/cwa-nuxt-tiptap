// Makes the site's Hocuspocus when the first editor connects, and stops it with the server only if it was made.
import type { Collaboration } from './collaboration'

let made: Promise<Collaboration> | undefined

export function collaborationServer() {
  made ??= import('./collaboration').then(async ({ createCollaboration }) => {
    const collaboration = createCollaboration()
    await collaboration.linked
    return collaboration
  })
  return made
}

export async function stopCollaboration() {
  await (await made)?.stop()
}
