// A timed click on the final, framed image. At the requested frame the cursor
// tip is exactly on the target, independent of resolution, fps or seek order.
import { AbsoluteFill, Easing, interpolate, useCurrentFrame, useVideoConfig } from "remotion"
import { clamp } from "../motion"
import { Cursor } from "../kit"
import { cueFrame } from "./cue-timing"
import type { OverlayProps } from "../types"

function unit(value: unknown) {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > 1)
    throw new Error("ClickCue: укажи x и y цели в долях кадра от 0 до 1")
  return value
}

export function ClickCue({ props, width, height, theme, u }: OverlayProps) {
  const frame = useCurrentFrame()
  const { fps, durationInFrames: n } = useVideoConfig()
  const click = cueFrame(props.at, fps, n)
  const x = unit(props.x) * width, y = unit(props.y) * height
  const dx = x > width - 260 * u ? -1 : 1, dy = y > height - 220 * u ? -1 : 1
  const travel = Math.min(click, Math.round(0.48 * fps))
  const t = (frame - click) / fps
  const move = interpolate(frame, [click - Math.max(1, travel), click], [1, 0], { ...clamp, easing: Easing.out(Easing.cubic) })
  const press = interpolate(t, [-0.08, 0, 0.13], [0, 1, 0], clamp)
  const settle = interpolate(t, [0, 0.54], [0, 1], clamp)
  const cursorX = x + dx * 215 * move * u
  const cursorY = y + dy * (115 * move + 48 * Math.sin(Math.PI * move)) * u
  const tip = 3 * 44 / 42 * 2 * (1 - 0.14 * press) * u
  const r = (20 + 120 * settle) * u
  return <AbsoluteFill style={{ pointerEvents: "none", overflow: "hidden" }}>
    {t >= 0 && settle < 1 && <div style={{
      position: "absolute", left: x - r, top: y - r, width: 2 * r, height: 2 * r,
      borderRadius: "50%", boxSizing: "border-box", border: `${(9 - 5 * settle) * u}px solid ${theme.accent}`,
      boxShadow: `0 0 0 ${3 * u}px ${theme.background}`, opacity: 1 - settle ** 2,
    }} />}
    <div style={{
      position: "absolute", left: cursorX, top: cursorY, transform: `scale(${dx},${dy})`,
      opacity: (1 - move ** 3) * interpolate(t, [0.22, 0.43], [1, 0], clamp),
    }}>
      <Cursor x={-tip} y={-tip} press={press} size={2} />
    </div>
  </AbsoluteFill>
}
