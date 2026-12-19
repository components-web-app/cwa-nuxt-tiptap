// The languages offered in the text panel, named in the admin's own language.
const OFFERED = ['en', 'fr', 'de', 'es', 'it', 'pt', 'nl', 'sv', 'da', 'nb', 'fi', 'pl', 'cs', 'el', 'tr', 'ru', 'uk', 'ar', 'he', 'fa', 'ur', 'hi', 'bn', 'zh-Hans', 'zh-Hant', 'ja', 'ko', 'cy', 'ga']
const RIGHT_TO_LEFT = ['ar', 'he', 'fa', 'ur']

export function languageName(lang: string) {
  try {
    return new Intl.DisplayNames([navigator.language], { type: 'language' }).of(lang) ?? lang
  }
  catch {
    return lang
  }
}

export function offeredLanguages(current: string | null, currentDir: string | null) {
  const offered = OFFERED.filter(lang => lang !== current).map(lang => ({ lang, dir: RIGHT_TO_LEFT.includes(lang) ? 'rtl' : null }))
  return (current ? [{ lang: current, dir: currentDir }, ...offered] : offered).map(({ lang, dir }) => ({ lang, dir, label: languageName(lang) }))
}
