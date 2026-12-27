import React from "react"
import { AbsoluteFill, Easing, interpolate, useCurrentFrame, useVideoConfig } from "remotion"
import { safeArea } from "../layout"
import type { OverlayProps } from "../types"

type Step = "connect" | "filter" | "save" | "document" | "open" | "reply" | "send"
type Data = { step: Step; title: string; items?: string[]; body?: string; text?: string; button?: string }

// One stable work surface. Geometry and timing live here, all example text
// belongs to the individual overlay, so a revision need not rewrite code.
export function Workflow({ props, width, height, theme: t, u }: OverlayProps) {
  const { step, title, items = [], body, text, button } = props as Data
  const frame = useCurrentFrame()
  const { durationInFrames, fps } = useVideoConfig()
  const safe = safeArea(width, height)
  const scale = Math.min(u, (height - safe.top - safe.bottom) / 1180)
  const end = Math.max(1, durationInFrames - 1)
  const hold = Math.min(0.35, 0.4 * fps / end)
  const progress = (a: number, b: number) => interpolate(frame / end, [a * (1 - hold), b * (1 - hold)], [0, 1],
    { extrapolateLeft: "clamp", extrapolateRight: "clamp", easing: Easing.out(Easing.cubic) })
  const card: React.CSSProperties = {
    background: t.card, color: t.cardForeground, border: "2px solid " + t.line, borderRadius: Math.max(18, t.radius),
    padding: 32, boxSizing: "border-box", position: "relative",
  }
  const msg: React.CSSProperties = { ...card, padding: "30px 34px", fontSize: 41, fontWeight: 600 }
  const activate = progress(0.14, 0.56)
  const sent = step === "send" && progress(0.72, 0.84) > 0.5
  const list = step === "save" || step === "filter"
  return <AbsoluteFill style={{ background: t.background, fontFamily: t.font, color: t.foreground }}>
    <div style={{ position: "absolute", left: width / 2, top: safe.top + (height - safe.top - safe.bottom) * 0.44,
      transform: "translate(-50%, -50%) scale(" + scale + ")", width: 824, fontSize: 44, fontWeight: 720,
      lineHeight: 1.18, display: "grid", gap: 24, overflowWrap: "anywhere" }}>
      <div style={{ display: "flex", gap: 18, alignItems: "center", fontSize: 42, fontFamily: t.displayFont }}>
        <span style={{ width: 14, height: 42, flexShrink: 0, borderRadius: 8, background: t.accent }} />
        {title}
      </div>
      {step === "connect" && <section data-cutroom-inset="24" style={{ ...card, padding: 38, display: "grid",
        gridTemplateColumns: "repeat(2, minmax(0, 1fr))", gap: 30 }}>
        {items.map((label, i) => {
          const p = progress(i / items.length, (i + 1) / items.length)
          const on = p > 0.82
          return <div key={i} style={{ position: "relative", border: "3px dashed " + t.line,
            borderRadius: 22, height: 184, background: t.background }}>
            <div style={{ position: "absolute", inset: -3, display: "grid", alignContent: "center", justifyItems: "center",
              gap: 14, borderRadius: 22, opacity: 0.3 + p * 0.7, transform: "translateY(" + (1 - p) * 24 + "px)",
              background: on ? t.accent : t.card, color: on ? t.accentForeground : t.cardForeground, fontSize: 37 }}>
              <span style={{ position: "absolute", width: 48, height: 26, top: -19, left: 42, background: "inherit", borderRadius: "26px 26px 0 0" }} />
              <span style={{ background: on ? t.accentForeground : t.line, width: 83, boxSizing: "border-box", padding: 5, borderRadius: 28 }}>
                <span style={{ display: "block", width: 32, height: 32, borderRadius: "50%", background: on ? t.accent : t.mute, marginLeft: p * 41 }} />
              </span>
              <span>{label}</span>
            </div>
          </div>
        })}
      </section>}
      {step === "open" && <div style={{ position: "relative" }}>
        <div style={{ display: "grid", gap: 24, opacity: 1 - progress(0.48, 0.79) }}>
          {items.map((label, i) => <div key={i} style={{ ...card, borderColor: !i ? t.accent : t.line }}>{label}</div>)}
        </div>
        <div style={{ position: "absolute", inset: 0, opacity: progress(0.5, 0.78),
          transform: "translateY(" + (1 - progress(0.5, 0.85)) * 24 + "px)" }}>
          <article data-cutroom-inset="22" style={{ ...msg, borderColor: t.accent }}>
            <strong style={{ display: "block", marginBottom: 22 }}>{items[0]}</strong>{body}
          </article>
        </div>
      </div>}
      {list && items.map((item, i) => {
        const rejected = step === "filter" && i === 0
        const picked = !rejected
        const p = step === "save" ? progress(i / items.length, (i + 1) / items.length)
          : rejected ? progress(0.38, 0.63) : progress(0.53, 0.91)
        return <article key={i} data-cutroom-inset="20" style={{ ...card, borderColor: p > 0.6 && picked ? t.accent : t.line,
          opacity: rejected ? 1 - 0.5 * p : step === "save" ? p : 1,
          transform: "translateY(" + (step === "save" ? (1 - p) * 40 : 0) + "px)", display: "flex", alignItems: "center", gap: 22 }}>
          <span style={{ position: "relative", flex: 1 }}>{item}
            {rejected && <span style={{ position: "absolute", left: 0, top: "52%", height: 5, background: t.mute, width: p * 100 + "%" }} />}
          </span>
          <span style={{ color: t.accent, opacity: p }}>{rejected ? "×" : "✓"}</span>
        </article>
      })}
      {step === "document" && <>
        <div style={{ ...msg, marginLeft: 90, background: t.accent, color: t.accentForeground }}>{body}</div>
        <div style={{ ...card, opacity: activate, transform: "translateY(" + (1 - activate) * 46 + "px)", display: "flex", alignItems: "center", gap: 24 }}>
          <span style={{ background: t.background, color: t.accent, padding: 16, borderRadius: 16, fontSize: 35 }}>{"</>"}</span>
          <span>{text}</span>
        </div>
      </>}
      {(step === "reply" || step === "send") && <>
        <article data-cutroom-inset="22" style={msg}>{body}</article>
        <article data-cutroom-inset="22" style={{ ...msg, marginLeft: 40, borderColor: t.accent, opacity: step === "send" ? 1 : activate,
          background: sent ? t.accent : t.card, color: sent ? t.accentForeground : t.cardForeground,
          transform: "translateY(" + (step === "send" ? 0 : (1 - activate) * 28) + "px)" }}>{text}{sent && "  ✓"}</article>
        <div style={{ position: "relative", justifySelf: "end", opacity: sent ? 0 : step === "send" ? 1 : progress(0.62, 0.9),
          padding: "22px 40px", borderRadius: 60, background: t.accent, color: t.accentForeground, fontSize: 38 }}>
          {button} ↑
          {step === "send" && <svg viewBox="0 0 36 42" width="60" height="70" style={{ position: "absolute",
            left: (1 - progress(0, 0.73)) * -190 + 96, top: 50 + (1 - progress(0, 0.73)) * 80 }}>
            <path d="M3 3 L32 26 L19 26 L25 38 L18 41 L12 28 L3 36 Z" stroke="white" strokeWidth="2" fill="#162233" />
          </svg>}
        </div>
      </>}
    </div>
  </AbsoluteFill>
}
