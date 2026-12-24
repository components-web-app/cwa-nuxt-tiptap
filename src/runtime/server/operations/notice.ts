// Words the notice an operation leaves on every window but its actor's, naming the newest change-history entry's person or agent when there is one.
export type NoticeKind = 'publish' | 'delete' | 'restore' | 'keep' | 'outside' | 'refuse'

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
  }
}

interface Entry { user?: { username?: string | null } | null, agent?: { name?: string | null } | null }

export function nameIn(body: unknown) {
  const newest = ((body ?? {}) as { entries?: Entry[] }).entries?.[0]
  return newest?.user?.username || newest?.agent?.name || undefined
}
