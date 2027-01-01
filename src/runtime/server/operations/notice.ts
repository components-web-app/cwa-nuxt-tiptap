// Words the notice an operation leaves on every window but the one that started it, naming the newest change-history entry's person or agent when there is one.
import type { OwnerCore } from '../owner/core'

export type NoticeKind = 'publish' | 'delete' | 'restore' | 'keep' | 'outside' | 'refuse' | 'unconfirmed' | 'gone'

export function noticeOf(kind: NoticeKind, name?: string) {
  switch (kind) {
    case 'publish':
      return name ? `Published by ${name}` : 'Published'
    case 'delete':
      return name ? `Deleted by ${name}` : 'Deleted'
    case 'restore':
      return name ? `Restored by ${name}` : 'Restored'
    case 'keep':
      return name ? `${name} kept their version` : 'Someone kept their version'
    case 'outside':
      return name ? `Changed outside the editor (by ${name})` : 'Changed outside the editor'
    case 'refuse':
      return name ? `Edit access removed for ${name}` : 'Edit access removed'
    case 'unconfirmed':
      return 'Someone\'s access couldn\'t be checked'
    case 'gone':
      return 'Deleted'
  }
}

interface Entry { user?: { username?: string | null } | null, agent?: { name?: string | null } | null }

function nameIn(body: unknown) {
  const newest = ((body ?? {}) as { entries?: Entry[] }).entries?.[0]
  return newest?.user?.username || newest?.agent?.name || undefined
}

export async function nameFor(core: Pick<OwnerCore, 'text' | 'request'>) {
  const iri = core.text.iri
  const answer = await core.request({ kind: 'history', iri, background: true }, iri).catch(() => ({ status: 0, body: undefined }))
  return answer.status >= 200 && answer.status < 300 ? nameIn(answer.body) : undefined
}
