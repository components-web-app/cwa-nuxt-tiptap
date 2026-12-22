// Stops the site's Hocuspocus within a time, and names each text it let go of with typing unsaved.
export function createStopping<Text>({ name, unsaved }: { name: (text: Text) => string, unsaved: (text: Text) => boolean }) {
  const lost = new Set<string>()

  return {
    unloading(text: Text) {
      unsaved(text) && lost.add(name(text))
    },
    async stop(destroy: () => Promise<void>, held: () => Text[], within: number, warn: (names: string[]) => void) {
      let timer: ReturnType<typeof setTimeout> | undefined
      const late = new Promise<false>((resolve) => {
        timer = setTimeout(() => resolve(false), within)
      })
      const finished = await Promise.race([destroy().then(() => true), late])
      clearTimeout(timer)
      const names = new Set([...lost, ...(finished ? [] : held().filter(unsaved).map(name))])
      names.size && warn([...names])
    },
  }
}
