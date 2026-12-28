import React, { useLayoutEffect, useRef, type CSSProperties, type ReactNode } from "react"
import { AbsoluteFill, continueRender, delayRender } from "remotion"
import { useLayout } from "../../layout"
import type { Theme } from "../../types"
import type { WorkflowStyle } from "../workflowMotion"

export const ink = "#172b45"
export const blue = "#106ac5"
export const ice = "#71ebd6"
export const paper = "linear-gradient(112deg,#fffefa,#f9f7ef)"
export const shadow = "0 2px 3px #40290d26,0 11px 18px #4e39191a,0 22px 42px #46361a24"
export const center: CSSProperties = { display: "flex", alignItems: "center", justifyContent: "center" }
export const label: CSSProperties = { fontSize: 29, fontWeight: 650, letterSpacing: ".025em", lineHeight: 1.16 }
export const serif: CSSProperties = { fontFamily: 'Georgia,"Liberation Serif",serif', letterSpacing: "-.045em" }
const backdrops = {
  editorial: "radial-gradient(ellipse at 32% 28%,#fcfaf3,#f1eee4 65%,#e0dbce)",
  realistic:
    "radial-gradient(ellipse at 90% 14%,#b4d7f7,transparent 58%),linear-gradient(150deg,#e1f3fc,#f4f8fc 66%,#e0eafa)",
  tech: "radial-gradient(ellipse at 38% 36%,#12425c,#091c30 42%,#060f1a 72%)",
}
export type Direction = { style: WorkflowStyle; progress: number }

// Measure actual glyphs once the pack fonts are ready. Keep a fixed width
// for wrapping, then shrink uniformly. The decision never depends on the
// previous frame, even when a renderer tab seeks between unrelated shots.
function Fitted({ children, height }: { children: ReactNode; height: number }) {
  const box = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const el = box.current!
    const handle = delayRender("Cutroom: workflow typography")
    let cancelled = false
    document.fonts.ready.then(() => {
      if (cancelled) return
      // Measure the resting layout so a focus pulse or a staggered reveal
      // cannot shrink the entire stage through transformed scroll bounds.
      const moving = Array.from(el.querySelectorAll<HTMLElement>("[data-moving-cell]"))
      const transforms = moving.map(cell => cell.style.transform)
      moving.forEach(cell => { cell.style.transform = "none" })
      const k = Math.min(1, height / Math.max(1, el.offsetHeight), el.offsetWidth / Math.max(1, el.scrollWidth))
      moving.forEach((cell, i) => { cell.style.transform = transforms[i] })
      el.style.transform = "scale(" + k + ")"
      continueRender(handle)
      cancelled = true
    })
    return () => {
      if (!cancelled) {
        cancelled = true
        continueRender(handle)
      }
    }
  })
  return (
    <div style={{ ...center, height }}>
      <div ref={box} style={{ width: "100%", flexShrink: 0, transformOrigin: "center" }}>
        {children}
      </div>
    </div>
  )
}

function Bezel({ children }: { children: ReactNode }) {
  return (
    <div
      style={{
        background: "linear-gradient(100deg,#53555c,#f4f6fb 1%,#53555d 3%,#cbd0d5 45%,#424753 86%,#fff 98%,#555)",
        borderRadius: 121,
        padding: 7,
        boxShadow: "-20px 34px 65px #0e345c38, -5px 6px 10px #0616254d,inset 0 0 0 2px #646d77",
      }}
    >
      <div style={{ background: "#0b0c0e", padding: 16, borderRadius: 114 }}>
        <div style={{ background: "#fcfdff", borderRadius: 98, padding: "27px 38px 44px" }}>
          <div
            style={{
              display: "flex",
              justifyContent: "space-between",
              alignItems: "center",
              padding: "0 26px 26px",
              color: "#101720",
              fontSize: 31,
              letterSpacing: "-.03em",
              fontWeight: 700,
            }}
          >
            <span>9:41</span>
            <span
              style={{
                width: 205,
                height: 52,
                background: "#090a0d",
                borderRadius: 50,
                boxShadow: "inset -16px 0 8px #11111b",
              }}
            />
            <svg width="106" height="32" fill="currentColor" viewBox="0 0 106 32">
              {[0, 1, 2, 3].map((i) => (
                <rect key={i} x={i * 11} y={18 - i * 5} width="8" height={10 + i * 5} rx="2" />
              ))}
              <rect x="54" y="4" width="46" height="24" rx="6" stroke="currentColor" strokeWidth="2" fill="none" />
              <rect x="58" y="8" width="38" height="16" rx="3" />
              <rect x="102" y="11" width="4" height="9" rx="1" />
            </svg>
          </div>
          {children}
        </div>
      </div>
    </div>
  )
}

function Folder({ children }: { children: ReactNode }) {
  return (
    <div style={{ position: "relative", transform: "rotate(-1.6deg)" }}>
      <div
        style={{
          position: "absolute",
          inset: "15px -9px -24px -7px",
          background: "linear-gradient(125deg,#efd09a,#d9ac68)",
          borderRadius: 18,
          transform: "rotate(4deg)",
          boxShadow: shadow,
        }}
      >
        <span
          style={{
            position: "absolute",
            right: 65,
            top: -52,
            width: 280,
            height: 63,
            background: "#e6bf80",
            borderRadius: "28px 28px 0 0",
          }}
        />
      </div>
      <section
        data-cutroom-inset="22"
        style={{
          position: "relative",
          background: paper,
          borderRadius: 7,
          boxShadow: shadow,
          padding: "75px 50px 60px",
        }}
      >
        <svg
          width="78"
          height="134"
          viewBox="0 0 90 178"
          style={{
            position: "absolute",
            top: -64,
            right: 49,
            filter: "drop-shadow(3px 4px 2px #302c2340)",
            transform: "rotate(12deg)",
          }}
        >
          {["#61676a", "#f7f8f6"].map((c, i) => (
            <path
              key={c}
              d="M75 41V133C75 179 9 179 9 133V30C9 -1 58 -1 58 30V126C58 150 28 150 28 126V46"
              stroke={c}
              strokeWidth={i ? 3 : 7}
              strokeLinecap="round"
              fill="none"
              transform={i ? "translate(-1,-1)" : undefined}
            />
          ))}
        </svg>
        {children}
      </section>
    </div>
  )
}

type StageProps = Direction & {
  openSurface?: boolean
  title?: string
  secondaryTitle?: boolean
  theme: Theme
  portrait: boolean
  closed: number
  children: ReactNode
}
export function WorkflowStage({
  openSurface = false,
  style,
  title = "",
  secondaryTitle = false,
  theme,
  portrait,
  closed,
  children,
}: StageProps) {
  const { width, height, u, safe, captions } = useLayout()
  const top = safe.top + 12 * u
  const bottom = Math.min(height - safe.bottom, captions?.y ?? height) - 22 * u
  const space = Math.max(1, bottom - top)
  const real = style === "realistic",
    editorial = style === "editorial"
  const color = style === "tech" ? "#f3f8ff" : ink
  const accent = style === "tech" ? ice : blue
  const scale = Math.min(u, (width - safe.left - safe.right) / 856, space / 1060)
  const hole = portrait ? 440 * scale : 0
  const reserved = (hole + 24 * scale) * (1 - closed)
  const bg = backdrops[style]
  const number = title.match(/^(\d+[.)])\s*(.+)$/)
  const heading = (
    <header
      style={{
        display: "flex",
        gap: 18,
        alignItems: "baseline",
        marginBottom: openSurface ? 60 : 37,
        ...(openSurface ? { justifyContent: "center", textAlign: "center" as const } : {}),
        fontFamily: theme.displayFont,
        fontSize: title.length > 28 ? 46 : 56,
        lineHeight: 1.09,
        fontWeight: 730,
        letterSpacing: "-.035em",
        ...(editorial ? serif : {}),
        ...(real
          ? { fontSize: title.length > 26 ? 38 : 46, padding: "14px 8px 26px", borderBottom: "2px solid #dfe5ec" }
          : {}),
        ...(secondaryTitle ? { fontSize: 41, fontWeight: 590, marginBottom: 46 } : {}),
      }}
    >
      {number && (
        <span style={{ ...label, whiteSpace: "nowrap", flexShrink: 0, color: accent, fontFamily: theme.font }}>
          {number[1]}
        </span>
      )}
      <span style={openSurface ? { textWrap: "balance" } : undefined}>{number?.[2] ?? title}</span>
    </header>
  )
  const content = (
    <>
      {title && heading}
      {children}
    </>
  )
  const available = (space - reserved) / scale
  return (
    <AbsoluteFill
      style={{
        fontFamily: theme.font,
        color,
        overflowWrap: "anywhere",
        lineHeight: 1.17,
        fontSize: 46,
        letterSpacing: "-.027em",
        fontWeight: 570,
      }}
    >
      <AbsoluteFill
        style={{
          background: bg,
          maskImage:
            reserved > 0
              ? "radial-gradient(circle at 50% " +
                (top + hole / 2) +
                "px,transparent " +
                (hole * 0.5 - 2) +
                "px,black " +
                hole * 0.5 +
                "px)"
              : undefined,
        }}
      >
        {!real && (
          <AbsoluteFill
            style={{
              opacity: editorial ? 0.29 : 0.12,
              backgroundImage: editorial
                ? "radial-gradient(#9b937f 1px, transparent 1.6px)"
                : "linear-gradient(90deg,#96c9fd63 1px,transparent 1px),linear-gradient(#96c9fd63 1px, transparent 1px)",
              backgroundSize: (editorial ? 32 : 90) * u + "px " + (editorial ? 32 : 90) * u + "px",
            }}
          />
        )}
      </AbsoluteFill>
      {portrait && <AbsoluteFill style={{ background: bg, opacity: closed }} />}
      {reserved > 0 && (
        <div
          style={{
            position: "absolute",
            left: (width - hole) / 2,
            top,
            width: hole,
            height: hole,
            boxSizing: "border-box",
            borderRadius: "50%",
            border: 7 * scale + "px solid white",
            opacity: 1 - closed,
          }}
        />
      )}
      <div
        style={{
          position: "absolute",
          left: width / 2,
          top: top + (space + reserved) / 2,
          width: editorial && !openSurface ? 804 : 856,
          transform:
            "translate(-50%,-50%) scale(" +
            scale +
            ")" +
            (real ? " perspective(5600px) rotateY(-6deg) rotateZ(1.3deg)" : ""),
        }}
      >
        {real ? (
          <div
            style={{
              height: available,
              maskImage: "linear-gradient(black " + (available - 50) + "px,transparent " + (available + 90) + "px)",
              padding: "0 90px 100px",
              margin: "0 -90px -100px",
              boxSizing: "content-box",
            }}
          >
            <Bezel>
              <Fitted height={available - 166}>{content}</Fitted>
              <div style={{ height: 390 }} />
            </Bezel>
          </div>
        ) : (
          <Fitted height={available - (editorial && !openSurface ? 140 : 50)}>
            {editorial && !openSurface ? <Folder>{content}</Folder> : content}
          </Fitted>
        )}
      </div>
    </AbsoluteFill>
  )
}
