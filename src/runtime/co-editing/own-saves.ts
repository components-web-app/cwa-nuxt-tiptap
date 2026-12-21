// Remembers what this window saved and the document it saved, to know its own saves when the API answers.
type Html = string | null

export interface OwnSave {
  html: Html
  doc?: Uint8Array
}

const KEPT = 20

export function createOwnSaves(sameWords: (a: Html, b: Html) => boolean) {
  const saves: OwnSave[] = []
  const versions = new Map<string, Uint8Array | undefined>()

  function add(save: OwnSave) {
    saves.push(save)
    saves.splice(0, saves.length - KEPT)
  }

  const has = (html: Html) => saves.some(save => save.html === html)

  return {
    add,
    has,
    hasVersion: (version: string) => versions.has(version),
    docOf: (version: string) => versions.get(version),
    answered(version: string, stored: Html) {
      if (versions.has(version)) {
        return
      }
      const waiting = saves.filter(save => save.doc)
      const save = waiting.findLast(save => save.html === stored) ?? waiting.findLast(save => sameWords(save.html, stored))
      if (!save && !has(stored)) {
        return
      }
      versions.set(version, save?.doc)
      if (save) {
        saves.slice(0, saves.indexOf(save) + 1).forEach(answered => delete answered.doc)
        save.html === stored || add({ html: stored })
      }
    },
  }
}
