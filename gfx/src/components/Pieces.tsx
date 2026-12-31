// The author's video laid out from separate pieces (core renderPieces). Every
// piece plays its own program frames; across a join with a transition both
// pieces play at once, the left one into its tail handle and the right one from
// its head handle, like a dissolve in an editor. The pieces are silent: the
// voice is one track (MainProps.audioUrl), so sync never depends on them.
import { AbsoluteFill, Sequence } from "remotion"
import { BaseVideo } from "./BaseVideo"
import { isShaderKind } from "../library/shader-cuts"
import { Transition } from "../library/transitions"
import { ShaderCut } from "./ShaderCut"
import type { Framing, PiecesVideo as Video, VideoPiece } from "../types"

const fill = { width: "100%", height: "100%", objectFit: "cover" } as const

/** A piece whose local frame 0 is composition frame `at`, closer when a punch cut framed it so. */
function Clip({ piece, at, shot }: { piece: VideoPiece; at: number; shot?: Framing }) {
  const video = <BaseVideo muted src={piece.url} trimBefore={Math.max(0, Math.round(piece.offset + at))} style={fill} />
  if (!shot) return video
  return <AbsoluteFill style={{ transform: `scale(${shot.scale})`, transformOrigin: `${shot.x * 100}% ${shot.y * 100}%` }}>{video}</AbsoluteFill>
}

export function PiecesVideo({ video, framing = [] }: { video: Video; framing?: Framing[] }) {
  const { pieces, transitions } = video
  const shot = new Map(framing.map((f) => [f.piece, f]))
  const into = new Map(transitions.map((t) => [t.a + 1, t]))
  const outOf = new Map(transitions.map((t) => [t.a, t]))
  return (
    <AbsoluteFill>
      {pieces.map((piece, i) => {
        // Outside the transitions on either side, the piece plays alone.
        const from = into.get(i)?.end ?? piece.from
        const to = outOf.get(i)?.start ?? piece.to
        if (to <= from) return null
        return (
          <Sequence key={`p${i}`} from={from} durationInFrames={to - from} layout="none">
            <AbsoluteFill><Clip piece={piece} at={from} shot={shot.get(i)} /></AbsoluteFill>
          </Sequence>
        )
      })}
      {transitions.map((t) => (
        <Sequence key={`t${t.a}`} from={t.start} durationInFrames={t.end - t.start} layout="none">
          {isShaderKind(t.kind) ? (
            <ShaderCut kind={t.kind} a={pieces[t.a]} b={pieces[t.a + 1]} at={t.start} length={t.end - t.start} direction={t.direction} seed={t.seed} x={t.x} y={t.y} />
          ) : <Transition
            kind={t.kind}
            from={<Clip piece={pieces[t.a]} at={t.start} shot={shot.get(t.a)} />}
            to={<Clip piece={pieces[t.a + 1]} at={t.start} shot={shot.get(t.a + 1)} />}
            start={0}
            end={t.end - t.start}
            direction={t.direction}
            blur={t.blur}
            seed={t.seed}
            x={t.x}
            y={t.y}
          />}
        </Sequence>
      ))}
    </AbsoluteFill>
  )
}
