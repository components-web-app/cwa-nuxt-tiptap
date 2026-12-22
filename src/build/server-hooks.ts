// Types the Nitro hook a site's server plugins use to add headers to co-editing's API calls.
export function serverHooksTypes(siteHost: string) {
  return `import type { CwaCollaborationRequest } from ${JSON.stringify(siteHost)}\ndeclare module 'nitropack/types' {\n  interface NitroRuntimeHooks {\n    'cwa:collaboration:request': (request: CwaCollaborationRequest) => void | Promise<void>\n  }\n}\nexport {}\n`
}
