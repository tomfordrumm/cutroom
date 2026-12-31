// One instance of each scene, including when both are decoded video.
// All geometry is in composition pixels, with progress supplied by Transition.
import { AbsoluteFill, Easing, interpolate } from "remotion"
import type { CutProps } from "./transitions-more"
import { CLAMP } from "./common"

const ease = Easing.bezier(0.55, 0, 0.18, 1)
const step = (p: number, start: number, end: number) => interpolate(p, [start, end], [0, 1], { ...CLAMP, easing: ease })

/** A small rounded window opens from the click point, then unfolds vertically. */
export function TapReveal({ p, from, to, o }: CutProps) {
  const { x, y, width, height, accent, u } = o
  const w = step(p, 0, 0.84) * width, h = step(p, 0.09, 1) * height
  const left = (width - w) * x, top = (height - h) * y
  const r = Math.min(w / 2, h / 2, 70 * u * Math.sin(Math.PI * p))
  const stroke = Math.min(w / 2, h / 2, 9 * u * Math.sin(Math.PI * p))
  const clipPath = `inset(${top}px ${width - left - w}px ${height - top - h}px ${left}px round ${r}px)`
  return <AbsoluteFill>
    <AbsoluteFill>{from}</AbsoluteFill>
    {h > 0 && <AbsoluteFill style={{ clipPath }}>
      <AbsoluteFill style={{ transformOrigin: `${100 * x}% ${100 * y}%`, transform: `scale(${1 + (1 - step(p, 0, 1)) * 0.12})` }}>{to}</AbsoluteFill>
      <div style={{ position: "absolute", left, top, width: w, height: h, borderRadius: r, boxShadow: `inset 0 0 0 ${stroke}px ${accent}` }} />
    </AbsoluteFill>}
  </AbsoluteFill>
}

/** A travelling slash pushes the old picture away and leaves the new one at rest. */
export function TrackCut({ p, from, to, o }: CutProps) {
  const { width, height, direction, accent, u } = o
  const horizontal = direction === "left" || direction === "right"
  const forward = direction === "right" || direction === "down"
  const length = horizontal ? width : height, cross = horizontal ? height : width
  const t = ease(p), tilt = 0.12 * cross, edge = t * (length + tilt)
  const band = 24 * u * Math.sin(Math.PI * p)
  const point = (a: number, b: number) => {
    const d = forward ? a : length - a
    return horizontal ? `${d}px ${b}px` : `${b}px ${d}px`
  }
  const strip = (a: number, b: number) => `polygon(${point(a, 0)}, ${point(b, 0)}, ${point(b - tilt, cross)}, ${point(a - tilt, cross)})`
  const shift = (fraction: number) => `translate${horizontal ? "X" : "Y"}(${(forward ? 1 : -1) * fraction * length}px)`
  return <AbsoluteFill style={{ overflow: "hidden" }}>
    <AbsoluteFill style={{ transform: shift(Math.max(0, edge - tilt) * 0.12 / length) }}>{from}</AbsoluteFill>
    <AbsoluteFill style={{ clipPath: strip(0, edge) }}>
      <AbsoluteFill style={{ transform: shift(Math.min(0, edge - length) * 0.08 / length) }}>{to}</AbsoluteFill>
    </AbsoluteFill>
    <AbsoluteFill style={{ background: accent, clipPath: strip(edge - band, edge + band) }} />
  </AbsoluteFill>
}
