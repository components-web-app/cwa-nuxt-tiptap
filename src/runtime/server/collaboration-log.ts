// Writes one line per co-editing event on the server, only when NUXT_CWA_COLLABORATION_LOG is on, and never cookies, tokens or text.
type Field = string | number | boolean | undefined

export type CollaborationLog = (event: string, fields?: Record<string, Field>) => void

export function collaborationLogOn(setting: unknown) {
  return ([true, 1, 'true', '1'] as unknown[]).includes(setting)
}

export function createCollaborationLog({ enabled, host }: { enabled: boolean, host: string }): CollaborationLog {
  if (!enabled) {
    return () => {}
  }
  return (event, fields = {}) => {
    const named = Object.entries(fields).filter(([, value]) => value !== undefined).map(([name, value]) => `${name}=${value}`)
    console.info(['[@cwa/nuxt-tiptap]', host, event, ...named].join(' '))
  }
}
