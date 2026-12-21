// Remembers what this window saved and the document it saved, to know its own saves when the API answers.
type Html = string | null

interface OwnSave {
  html: Html
  doc?: Uint8Array
  answered?: boolean
}

// One save per key typed, so an answer can come many saves later. Only the newest keep their document, which is larger.
const KEPT = 500
const KEPT_DOCS = 20

export function createOwnSaves(wordsOf: (html: Html) => string) {
  const saves: OwnSave[] = []
  const versions = new Map<string, Uint8Array | undefined>()

  function add(save: OwnSave) {
    saves.push(save)
    saves.splice(0, saves.length - KEPT)
    const old = saves.at(-KEPT_DOCS - 1)
    old && delete old.doc
  }

  function sentAs(stored: Html) {
    const waiting = saves.filter(save => !save.answered)
    const exact = waiting.findLast(save => save.html === stored)
    if (exact) {
      return exact
    }
    const words = wordsOf(stored)
    return waiting.findLast(save => wordsOf(save.html) === words)
  }

  const has = (html: Html) => saves.some(save => save.html === html)

  return {
    add: (html: Html, doc: Uint8Array) => add({ html, doc }),
    has,
    hasVersion: (version: string) => versions.has(version),
    docOf: (version: string) => versions.get(version),
    answered(version: string, stored: Html) {
      if (versions.has(version)) {
        return
      }
      const sent = sentAs(stored)
      if (!sent && !has(stored)) {
        return
      }
      versions.set(version, sent?.doc)
      if (!sent) {
        return
      }
      for (const save of saves.slice(0, saves.indexOf(sent) + 1)) {
        save.answered = true
        delete save.doc
      }
      sent.html === stored || add({ html: stored, answered: true })
    },
  }
}
