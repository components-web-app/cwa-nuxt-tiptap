// Makes every Yjs client id in a test come from a seed, so a model run plays out the same way each time.
import { webcrypto } from 'node:crypto'

let value = 1

export function seedRandom(seed: number) {
  value = seed >>> 0 || 1
}

function next() {
  value ^= value << 13
  value ^= value >>> 17
  value ^= value << 5
  return value >>> 0
}

Object.defineProperty(webcrypto, 'getRandomValues', {
  configurable: true,
  value: <T extends ArrayBufferView>(array: T) => {
    const words = new Uint32Array(array.buffer, array.byteOffset, Math.floor(array.byteLength / 4))
    words.forEach((_, index) => words[index] = next())
    return array
  },
})
