import { useEffect, useState } from "react"
import { AbsoluteFill, cancelRender, continueRender, delayRender, Easing, interpolate, useCurrentFrame, useVideoConfig } from "remotion"
import { useLayout } from "../layout"
import type { OverlayProps, Theme } from "../types"
import { CLAMP, mix } from "./common"

const number = (n: number) => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, "\u202f")
const ease = Easing.bezier(0.33, 0, 0.18, 1)
const progress = (t: number, start: number, end: number) =>
  interpolate(t, [start, end], [0, 1], { ...CLAMP, easing: ease })

function value(n: unknown) {
  if (typeof n !== "number" || !Number.isSafeInteger(n) || n < 0)
    throw Error("DualGauge: before и after — неотрицательные целые числа")
  return n
}

function deltaText(before: number, after: number) {
  const d = after - before
  const sign = d < 0 ? "−" : d > 0 ? "+" : ""
  if (before === 0) return sign + number(after)
  const pct = Math.abs(d) / before * 100
  if (d !== 0 && pct < 0.5) return sign + number(Math.abs(d))
  return sign + number(Math.round(pct)) + "%"
}

// Measure only once, including all possible digit widths. The counters never
// rescale as their values change, even when crossing a thousands separator.
function useSizes(font: string, title: string, labels: string, digits: string, delta: string) {
  const [handle] = useState(() => delayRender("DualGauge font"))
  const [sizes, setSizes] = useState([58, 46, 105, 78])
  useEffect(() => {
    let live = true
    const spec = '800 100px "' + font + '"'
    document.fonts.load(spec, title + labels + "0123456789−+%").then(() => {
      if (!live) return
      const ctx = document.createElement("canvas").getContext("2d")!
      ctx.font = spec
      const width = (s: string) => Math.max(0.01, ctx.measureText(s).width / 100)
      const widest = Math.max(...Array.from("0123456789", width))
      const counter = digits.replace(/\D/g,"").length * widest + width(digits.replace(/\d/g,""))
      setSizes([Math.min(67, 815 / width(title)), Math.min(46, 375 / Math.max(...labels.split("\n").map(width))),
        Math.min(108, 394 / counter), Math.min(84, 696 / width(delta))])
      continueRender(handle)
    }).catch(cancelRender)
    return () => { live = false }
  }, [font, title, labels, digits, delta, handle])
  return sizes
}

// The angle and the printed integer are derived from the same reading.
// A semicircle spans zero to the larger final number on BOTH instruments.
function Dial({ reading, max, colour, theme }: { reading: number; max: number; colour: string; theme: Theme }) {
  const p = reading / max
  const arc = "M 50 190 A 150 150 0 0 1 350 190"
  const track = mix(theme.foreground, theme.background, 10)
  return <svg viewBox="0 0 400 210" width={400} height={210} style={{ display: "block" }}>
    <path d={arc} fill="none" stroke={track} strokeWidth={28} strokeLinecap="round" />
    {p > 0 && <path d={arc} fill="none" stroke={colour} strokeWidth={28} strokeLinecap="round"
      pathLength={1} strokeDasharray={p + " 1"} />}
    {Array.from({ length: 21 }, (_, i) =>
      <path key={i} d={i % 5 === 0 ? "M 200 11 v -9" : "M 200 11 v -4"}
        transform={"rotate(" + (i*9-90) + " 200 190)"} strokeWidth={i%5===0 ? 4 : 3}
        stroke={i / 20 <= p ? colour : theme.line} strokeLinecap="round" />)}
    <g transform={"rotate(" + (180*p-90) + " 200 190)"}>
      <path d="M 189 190 L 197 72 Q 200 65 203 72 L 211 190 Z" fill={colour} />
      <circle cx={200} cy={190} r={16} fill={colour}/>
      <circle cx={200} cy={190} r={6} fill={theme.background}/>
    </g>
  </svg>
}

export function DualGauge({ props, theme, u, width, height }: OverlayProps) {
  const frame = useCurrentFrame()
  const { durationInFrames: n, fps } = useVideoConfig()
  const { safe, captions } = useLayout()
  const before = value(props.before), after = value(props.after)
  const title = String(props.title ?? "").trim()
  const labels = [String(props.beforeLabel ?? "Было"), String(props.afterLabel ?? "Стало")].map(s => s.replace(/\s+/g," ").trim())
  const limit = props.bottomLimit ?? 1
  if (typeof limit !== "number" || !Number.isFinite(limit) || limit < 0.3 || limit > 1)
    throw Error("DualGauge: bottomLimit от 0.3 до 1")
  if (!title || !labels[0] || !labels[1]) throw Error("DualGauge: нужны заголовок и подписи")
  const max = Math.max(1, before, after), delta = deltaText(before, after)
  const [heading, label, size, badge] = useSizes(theme.displayFont, title, labels.join("\n"), number(max), delta)
  let top = safe.top, bottom = Math.min(height - safe.bottom, height * limit)
  if (captions && props.hideCaptions !== true && captions.y < bottom && captions.y + captions.h > top) {
    if (captions.y - top >= bottom - captions.y - captions.h) bottom = captions.y - 20*u
    else top = captions.y + captions.h + 20*u
  }
  const scale = Math.min((width-safe.left-safe.right)/840, (bottom-top)/620, u*1.35)
  if (scale <= 0) throw Error("DualGauge: освободи место между заголовком и субтитрами")
  const t = frame / Math.max(1, Math.min(n-1, fps*5))
  const enter = progress(t, 0, 0.09)
  const payoff = progress(t, 0.59, 0.68)
  const accent = mix(theme.accent, theme.foreground, 84)
  return <AbsoluteFill style={{ background: theme.background, color: theme.foreground, fontFamily: '"' + theme.displayFont + '", sans-serif',
    fontWeight: 800, letterSpacing: "-0.03em", lineHeight: 1.1, textAlign:"center", whiteSpace: "nowrap" }}>
    <div style={{ position:"absolute", top:(top+bottom-620*scale)/2, left:(width-840*scale)/2, width:840,
      height:620, transformOrigin:"0 0", transform:"scale("+scale+")" }}>
      <div style={{ fontSize:heading, lineHeight:"79px", transform:"translateY(" + ((1-enter)*12) + "px)" }}>{title}</div>
      {[before, after].map((target,i) => {
        // Cap the faster, shorter count by the longer one. Even a paused
        // intermediate frame must not suggest the opposite comparison.
        const lead = progress(t, 0.065, 0.565)
        const cap = (target + (max - target) * 0.55) * lead
        const reading = Math.round(Math.min(target * progress(t, 0.065, 0.405), cap))
        const colour = i ? accent : theme.foreground
        return <div key={i} style={{ position:"absolute", width:400, left:440*i, top:98, color:colour }}>
          <div style={{ fontSize:label, fontWeight:600, lineHeight:"62px" }}>{labels[i]}</div>
          <div style={{ marginTop:14 }}><Dial reading={reading} max={max} colour={colour} theme={theme}/></div>
          <div style={{ fontSize:size, fontVariantNumeric:"tabular-nums", letterSpacing:"-0.045em", lineHeight:"120px" }}>{number(reading)}</div>
        </div>
      })}
      <div style={{ position:"absolute", width:"100%", top:505, textAlign:"center", opacity:payoff, transform:"translateY(" + (18*(1-payoff)) + "px)" }}>
        <span style={{ display:"inline-block", lineHeight:"106px", fontSize:badge, padding:"0 37px", borderRadius:56,
          color:accent, background:mix(theme.accent, theme.background, 10) }}>{delta}</span>
      </div>
    </div>
  </AbsoluteFill>
}
