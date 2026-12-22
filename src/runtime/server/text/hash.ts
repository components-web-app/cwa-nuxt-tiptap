// Hashes text to a 32-bit number other than 0, the same on every server.
export function hashText(text: string) {
  let hash = 0x811C9DC5
  for (const char of text) {
    hash = Math.imul(hash ^ char.charCodeAt(0), 0x01000193) >>> 0
  }
  return hash || 1
}
