// How far the music bed sits from its pause level at a moment: 0 under speech,
// 1 in a pause. Pure, so the worker's tests can run it.
//
// Words are padded (`lead` before, `tail` after: Whisper's edges are loose)
// and gaps shorter than `bridge` are bridged, so the music does not pump
// between phrases. Two shapes:
//   - legacy (versions frozen without `duck`): the same ramp both ways,
//     linear in amplitude;
//   - `duck`: it goes down over `attack` and reaches the bed before the first
//     word, and comes back up slowly over `release`, linear in dB.

export type MusicDuck = { lead: number; tail: number; bridge: number; attack: number; release: number }

export type Word = { start: number; end: number }

const LEGACY = { lead: 0.15, tail: 0.35, bridge: 0.8, ramp: 0.3 }

/** Speech intervals in seconds: words padded and short gaps bridged. */
export function speechIntervals(words: Word[], { lead, tail, bridge }: { lead: number; tail: number; bridge: number } = LEGACY) {
  const sorted = [...words].sort((a, b) => a.start - b.start)
  const out: [number, number][] = []
  for (const w of sorted) {
    const start = w.start - lead
    const end = w.end + tail
    const last = out.at(-1)
    if (last && start - last[1] < bridge) last[1] = Math.max(last[1], end)
    else out.push([start, end])
  }
  return out
}

/** Legacy: 0 in speech, rising to 1 within `ramp` seconds of the nearest speech edge. */
export function legacyPause(t: number, intervals: [number, number][]) {
  let distance = Infinity
  for (const [start, end] of intervals) {
    if (t >= start && t <= end) return 0
    distance = Math.min(distance, Math.abs(t - start), Math.abs(t - end))
    if (start > t + LEGACY.ramp) break
  }
  return Math.min(1, distance / LEGACY.ramp)
}

/** 0 in speech; before it, down over `attack`; after it, up over `release`. The lowest of all intervals wins. */
export function duckPause(t: number, intervals: [number, number][], duck: MusicDuck) {
  let amount = 1
  for (const [start, end] of intervals) {
    if (start - duck.attack > t) break
    if (t >= start && t <= end) return 0
    const x = t < start ? (start - t) / duck.attack : (t - end) / duck.release
    amount = Math.min(amount, Math.max(0, Math.min(1, x)))
  }
  return amount
}

/** Music volume at program second `t` between `volume` (under speech) and `pauseVolume`. */
export function musicVolume(t: number, intervals: [number, number][], volume: number, pauseVolume: number, duck: MusicDuck | null) {
  if (!duck) return volume + (pauseVolume - volume) * legacyPause(t, intervals)
  const x = duckPause(t, intervals, duck)
  if (volume <= 0 || pauseVolume <= 0) return volume + (pauseVolume - volume) * x
  // Linear in dB: the ear hears a level change, not an amplitude change.
  return volume * (pauseVolume / volume) ** x
}
