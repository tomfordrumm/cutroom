// Music and sound effects. The music bed ducks under speech: `volume` while
// the author talks, `pauseVolume` in pauses (gfx/src/duck.ts has the shape).
import { useMemo } from "react"
import { Audio, interpolate, Sequence } from "remotion"
import { musicVolume, speechIntervals, type MusicDuck } from "../duck"
import { clamp } from "../motion"
import type { AudioTrack, Word } from "../types"

export function AudioTracks({ tracks, words, fps, duck = null }: { tracks: AudioTrack[]; words: Word[]; fps: number; duck?: MusicDuck | null }) {
  const intervals = useMemo(() => speechIntervals(words, duck ?? undefined), [words, duck])
  return (
    <>
      {tracks.map((track) => {
        const length = Math.max(1, track.to - track.from)
        const fadeIn = Math.max(1, Math.round((track.fadeIn ?? 0) * fps))
        const fadeOut = Math.max(1, Math.round((track.fadeOut ?? 0) * fps))
        const volume = (f: number) => {
          const envelope = Math.min(interpolate(f, [0, fadeIn], [0, 1], clamp), interpolate(f, [length - fadeOut, length], [1, 0], clamp))
          if (track.type === "sfx") return track.volume * envelope
          return musicVolume((track.from + f) / fps, intervals, track.volume, track.pauseVolume ?? track.volume, duck) * envelope
        }
        return (
          <Sequence key={track.id} from={track.from} durationInFrames={length} layout="none">
            <Audio src={track.src} volume={volume} trimBefore={Math.round((track.offset ?? 0) * fps)} loop={track.loop} />
          </Sequence>
        )
      })}
    </>
  )
}
