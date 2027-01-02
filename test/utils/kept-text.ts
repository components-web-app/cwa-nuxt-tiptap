// Whether the text a Keep mine gave is the text expected, allowing only letters a kept stretch ran into moved to that stretch's edge.
const LETTER = /^[\p{L}\p{M}\p{N}_]+$/u
const SPACE = /\s/

function swaps(first: string, second: string, run: string, letters: string, opening: boolean) {
  return LETTER.test(letters) && first === second && SPACE.test(opening ? run[0]! : run[run.length - 1]!) && !SPACE.test(opening ? run[run.length - 1]! : run[0]!)
}

function movesAt(want: string, have: string, at: number) {
  const moves: string[] = []
  for (let letters = 1; at + letters <= Math.max(have.length, want.length) && (LETTER.test(have.slice(at, at + letters)) || LETTER.test(want.slice(at, at + letters))); letters++) {
    for (let length = 1; at + letters + length <= want.length; length++) {
      const run = want.slice(at, at + length)
      const right = swaps(have.slice(at + letters, at + letters + length), run, run, have.slice(at, at + letters), true) && want.startsWith(have.slice(at, at + letters), at + length) && !LETTER.test(want[at + length + letters] ?? '')
      const moved = have.slice(at, at + length)
      const left = swaps(want.slice(at + letters, at + letters + length), moved, moved, want.slice(at, at + letters), false) && have.startsWith(want.slice(at, at + letters), at + length) && !LETTER.test(want[at - 1] ?? '')
      ;(right || left) && moves.push(have.slice(0, at + letters + length) + want.slice(at + letters + length))
    }
  }
  return moves
}

export function keptAsExpected(have: string, want: string): boolean {
  let at = 0
  while (at < want.length && want[at] === have[at]) {
    at++
  }
  let from = at
  while (from > 0 && LETTER.test(want[from - 1]!)) {
    from--
  }
  const starts = Array.from({ length: at - from + 1 }, (_, nth) => from + nth)
  return want === have || (want.length === have.length && starts.flatMap(start => movesAt(want, have, start)).some(next => keptAsExpected(have, next)))
}
