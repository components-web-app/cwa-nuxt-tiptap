// Builds the operation pipeline on a fake owner core, opened and wired to the fake bus, and reads back what its last unlock carried.
import { createPipeline } from '../../src/runtime/server/operations/pipeline'
import { createOpsWorld } from './ops-core'

export function ready(options: Parameters<typeof createOpsWorld>[0] = {}) {
  const world = createOpsWorld(options)
  const pipeline = world.attach(createPipeline(world.core))
  pipeline.open()
  const unlocked = () => world.of('unlock').at(-1)
  return { world, pipeline, unlocked }
}
