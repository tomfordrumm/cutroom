import type { PlacedOverlay, Word } from "./types"

// Restart pagination across a graphic with its own text. Audio ducking still
// receives the complete transcript, including words spoken under the graphic.
export function captionWindow(layers: PlacedOverlay[], frame: number) {
  let from = 0, to = Infinity
  for (const layer of layers) {
    if (layer.type === "zoom" || layer.props.hideCaptions !== true) continue
    if (layer.to <= frame) from = Math.max(from, layer.to)
    else if (layer.from > frame) to = Math.min(to, layer.from)
    else return { hidden: true, from: 0, to: 0 }
  }
  return { hidden: false, from, to }
}

export function visibleWords(words: Word[], from: number, to: number, fps: number) {
  if (!from && to === Infinity) return words
  // Assign a word crossing the edge to a single side, even for one-frame gaps.
  return words.filter(word => {
    const middle = (word.start + word.end) * fps / 2
    return middle >= from && middle < to
  })
}

type CaptionWord = Word & { captionJoin?: string; captionBreak?: boolean }
type Page = { words: Word[]; start: number; end: number }

function sentenceBoundary(previous: Word, next: CaptionWord, pause: number) {
  if (/[.!?…]["'»”’\])}]*$/u.test(previous.text)) return true
  if (next.captionBreak !== undefined) return next.captionBreak
  // Legacy timelines can lack separators. A pause plus ordinary sentence
  // case is a hint. Do not separate every capital, acronym or brand.
  return pause >= 0.18 && /\p{Ll}$/u.test(previous.text) && /^\p{Lu}\p{Ll}+$/u.test(next.text)
}

export function paginate(words: CaptionWord[], perPage: number): Page[] {
  const pages: Page[] = []
  let current: Word[] = []
  const flush = () => {
    if (current.length) pages.push({ words: current, start: current[0].start, end: current[current.length - 1].end })
    current = []
  }
  for (const word of words) {
    const previous = current[current.length - 1]
    const pause = previous ? word.start - previous.end : 0
    // Merge only after filtering hidden words and before counting the page.
    // Preserve the dictionary's own spelling and both tokens' speech span.
    if (previous && word.captionJoin && pause <= 0.6) {
      current[current.length - 1] = {
        start: previous.start, end: Math.max(previous.end, word.end),
        text: previous.text + word.captionJoin + word.text,
      }
      continue
    }
    if (current.length >= perPage || pause > 0.6 || (previous && sentenceBoundary(previous, word, pause))) flush()
    current.push(word)
  }
  flush()
  return pages
}
