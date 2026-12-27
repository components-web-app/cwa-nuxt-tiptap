import { describe, expect, test } from 'vitest'
import { createInbox } from './inbox'
import { deferred } from '../../../../test/utils/deferred'

function slow() {
  const started: string[] = []
  const turns = new Map<string, ReturnType<typeof deferred>>()
  const handle = (message: string) => {
    started.push(message)
    const turn = deferred()
    turns.set(message, turn)
    return turn.promise
  }
  const finish = async (message: string) => {
    turns.get(message)!.resolve()
    await new Promise(resolve => setTimeout(resolve, 0))
  }
  return { started, handle, finish }
}

describe('an inbox', () => {
  test('messages are handed over in the order heard, one at a time, each after the one before it finishes', async () => {
    const inbox = createInbox<string>()
    const { started, handle, finish } = slow()
    inbox.open(handle)

    inbox.put('a')
    inbox.put('b')
    inbox.put('c')
    const first = [...started]
    await finish('a')
    const second = [...started]
    await finish('b')

    expect([first, second, started]).toEqual([['a'], ['a', 'b'], ['a', 'b', 'c']])
  })

  test('messages put before it opens are handed over once it does, in order', () => {
    const inbox = createInbox<string>()
    const heard: string[] = []

    inbox.put('a')
    inbox.put('b')
    const before = [...heard]
    inbox.open(message => void heard.push(message))
    const opened = [...heard]
    inbox.put('c')

    expect([before, opened, heard]).toEqual([[], ['a', 'b'], ['a', 'b', 'c']])
  })

  test('a message whose handler fails, at once or later, holds back none after it', async () => {
    const inbox = createInbox<string>()
    const heard: string[] = []

    inbox.put('a')
    inbox.put('b')
    inbox.put('c')
    inbox.open((message) => {
      heard.push(message)
      if (message === 'a') {
        throw new Error('a')
      }
      return message === 'b' ? Promise.reject(new Error('b')) : undefined
    })
    await new Promise(resolve => setTimeout(resolve, 0))

    expect(heard).toEqual(['a', 'b', 'c'])
  })

  test('a closed inbox drops what it holds and everything after', async () => {
    const waiting = createInbox<string>()
    const running = createInbox<string>()
    const heard: string[] = []
    const { started, handle, finish } = slow()

    waiting.put('a')
    waiting.close()
    waiting.open(message => void heard.push(message))
    waiting.put('b')
    running.open(handle)
    running.put('c')
    running.put('d')
    running.close()
    running.put('e')
    await finish('c')

    expect([heard, started]).toEqual([[], ['c']])
  })
})
