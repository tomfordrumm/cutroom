// One fixed line and one shifting word. Measure both states with the actual
// loaded display font before revealing either. The baseline stays put.
import { useEffect, useState } from "react"
import { AbsoluteFill, cancelRender, continueRender, delayRender, Easing, interpolate, useCurrentFrame, useVideoConfig } from "remotion"
import { clamp } from "../motion"
import { useLayout } from "../layout"
import type { OverlayProps } from "../types"

function useWidths(font: string, line: string, before: string, after: string) {
  const [handle] = useState(() => delayRender("WordShift font"))
  const [widths, setWidths] = useState([1, 1, 1])
  useEffect(() => {
    let active = true
    const spec = `800 100px "${font}"`
    document.fonts.load(spec, line + before + after).then(() => {
      if (!active) return
      const ctx = document.createElement("canvas").getContext("2d")!
      ctx.font = spec
      setWidths([line, before, after].map(text => Math.max(0.01, ctx.measureText(text).width / 100)))
      continueRender(handle)
    }).catch(cancelRender)
    return () => { active = false }
  }, [font, line, before, after, handle])
  return widths
}

export function WordShift({ props, theme, u, width, height }: OverlayProps) {
  const frame = useCurrentFrame()
  const { fps, durationInFrames: n } = useVideoConfig()
  const { safe, captions } = useLayout()
  const line = String(props.line ?? "").trim()
  const before = String(props.before ?? "").trim()
  const after = String(props.after ?? "").trim()
  const [label, first, last] = useWidths(theme.displayFont, line, before, after)
  if (!before || !after) throw new Error("WordShift: заполни оба состояния before и after")
  const room = width - safe.left - safe.right
  let top = safe.top, bottom = height - safe.bottom
  if (props.bottomLimit !== undefined) {
    const limit = props.bottomLimit
    if (typeof limit !== "number" || !Number.isFinite(limit) || limit < 0.3 || limit > 1)
      throw new Error("WordShift: bottomLimit — доля высоты от 0.3 до 1")
    bottom = Math.min(bottom, height * limit)
  }
  if (captions && props.hideCaptions !== true && captions.y < bottom && captions.y + captions.h > top) {
    if (captions.y - top >= bottom - captions.y - captions.h) bottom = captions.y - 20 * u
    else top = captions.y + captions.h + 20 * u
  }
  const available = Math.max(1, bottom - top)
  const at = Number.isFinite(props.at) ? Math.round(Number(props.at) * fps) : Math.round(n * 0.45)
  const span = Math.max(1, Math.min(Math.round(fps * 0.34), Math.floor(n / 3)))
  const start = Math.max(0, Math.min(n - span - 1, at - Math.floor(span / 2)))
  const shift = interpolate(frame, [start, start + span], [0, 1], { ...clamp, easing: Easing.bezier(0.68, 0, 0.18, 1) })
  const intro = interpolate(frame, [0, Math.max(1, Math.min(start, Math.round(0.25 * fps)))], [0, 1], { ...clamp, easing: Easing.out(Easing.cubic) })
  const size = Math.min(room * 0.975 / Math.max(first, last), 290 * u, available * 0.43)
  const lineSize = Math.min(room * 0.975 / label, Math.max(size * 0.66, 83 * u), available * 0.32)
  const h = size * 1.22
  const mark = ((first - before.length * 0.035) * (1 - shift) + (last - after.length * 0.035) * shift) * size
  return <AbsoluteFill style={{ background: theme.background, fontFamily: `"${theme.displayFont}"`, fontWeight: 800, color: theme.foreground }}>
    <div style={{ position: "absolute", left: safe.left, width: room, top, height: available, display: "flex", flexDirection: "column", justifyContent: "center", whiteSpace: "nowrap" }}>
      {line && <div style={{ fontSize: lineSize, letterSpacing: "-0.035em", lineHeight: 1.14, transform: `translateY(${(1 - intro) * -0.15}em)` }}>{line}</div>}
      <div style={{ position: "relative", height: h, overflow: "hidden", fontSize: size, letterSpacing: "-0.035em", lineHeight: 1.22 }}>
        {[before, after].map((word, i) => <div key={i} style={{
          position: "absolute", left: 0, top: 0, color: i ? theme.accent : theme.foreground,
          transform: `translateY(${(i - shift) * h + (1 - intro) * 0.075 * h}px)`,
        }}>{word}</div>)}
      </div>
      <div style={{ width: mark * intro, height: size * 0.064, background: theme.accent, alignSelf: "flex-start" }} />
    </div>
  </AbsoluteFill>
}
