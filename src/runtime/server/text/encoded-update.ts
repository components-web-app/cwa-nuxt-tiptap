// Writes a Yjs update as the base64 text the API stores, and reads it back.
export function encodeUpdate(update: Uint8Array) {
  return Buffer.from(update).toString('base64')
}

export function decodeUpdate(encoded: string) {
  return new Uint8Array(Buffer.from(encoded, 'base64'))
}
