// The icons of the text panel's buttons.
import { h } from 'vue'

function icon(...paths: string[]) {
  return () => h('svg', { 'viewBox': '0 0 24 24', 'fill': 'none', 'stroke': 'currentColor', 'stroke-width': 2.5 }, paths.map(d => h('path', { d })))
}

export const ICONS = {
  bold: icon('M7 4h6a4 4 0 0 1 0 8H7zM7 12h7a4 4 0 0 1 0 8H7z'),
  italic: icon('M10 4h9M5 20h9M14.5 4l-5 16'),
  underline: icon('M7 3v8a5 5 0 0 0 10 0V3M5 21h14'),
  link: icon('M10 14a4 4 0 0 0 6 0l3-3a4 4 0 0 0-6-6l-1 1', 'M14 10a4 4 0 0 0-6 0l-3 3a4 4 0 0 0 6 6l1-1'),
  language: icon('M3 12a9 9 0 1 0 18 0a9 9 0 1 0-18 0', 'M3 12h18M12 3c3.5 4 3.5 14 0 18M12 3c-3.5 4-3.5 14 0 18'),
  style: icon('M6 9l6 6 6-6'),
}
