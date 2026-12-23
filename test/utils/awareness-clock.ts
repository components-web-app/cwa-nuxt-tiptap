// Lets y-protocols' Awareness read the clock a test fakes, as lib0 takes Date.now once when it loads.
import { vi } from 'vitest'

vi.mock('lib0/time', async () => ({ ...await vi.importActual<typeof import('lib0/time')>('lib0/time'), getUnixTime: () => Date.now() }))
