// Makes every Yjs client id and server editor ID in a test come from a seed once a test seeds it, so a model run plays out the same way each time; it is set up before Yjs loads, as lib0 takes the random source once when it loads.
import { webcrypto } from 'node:crypto'

type Getter = <T extends ArrayBufferView>(array: T) => T

const state = ((globalThis as { [key: symbol]: unknown })[Symbol.for('cwa:seeded-random')] ??= { value: 0, real: webcrypto.getRandomValues.bind(webcrypto) as Getter }) as { value: number, real: Getter }
state.value = 0

export function seedRandom(seed: number) {
  state.value = seed >>> 0 || 1
}

function next() {
  state.value ^= state.value << 13
  state.value ^= state.value >>> 17
  state.value ^= state.value << 5
  state.value >>>= 0
  return state.value
}

Object.defineProperty(webcrypto, 'getRandomValues', {
  configurable: true,
  value: <T extends ArrayBufferView>(array: T) => {
    if (!state.value) {
      return state.real(array)
    }
    const words = new Uint32Array(array.buffer, array.byteOffset, Math.floor(array.byteLength / 4))
    words.forEach((_, index) => words[index] = next())
    return array
  },
})
