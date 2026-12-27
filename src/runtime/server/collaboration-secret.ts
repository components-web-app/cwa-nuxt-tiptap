// Reads NUXT_CWA_COLLABORATION_SECRET, which co-editing needs to start: any text of at least 32 characters, the same on every server of a site, that the server signs the records it keeps for each shared text with.
const SECRET_LENGTH = 32

export const NO_SECRET = `Co-editing is off: set NUXT_CWA_COLLABORATION_SECRET to at least ${SECRET_LENGTH} characters of text, not only digits, for example the output of \`openssl rand -base64 48\`, the same on every server of the site.`

export function collaborationSecret(setting: unknown) {
  return typeof setting === 'string' && setting.length >= SECRET_LENGTH ? setting : undefined
}
