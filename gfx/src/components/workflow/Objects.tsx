import React, { useId, type CSSProperties } from "react"
import { ramp } from "../workflowMotion"
import { blue, center, ice, ink, label, paper, serif, shadow, type Direction } from "./Stage"

export function Highlight({
  value,
  phrase,
  progress,
  dark = false,
}: {
  value: string
  phrase?: string
  progress: number
  dark?: boolean
}) {
  const pos = phrase ? value.toLowerCase().indexOf(phrase.toLowerCase()) : -1
  if (!phrase || pos < 0) return <>{value}</>
  const color = dark ? "#1d6c6d" : "#ffdf78"
  return (
    <>
      {value.slice(0, pos)}
      <span
        style={{
          backgroundImage: "linear-gradient(transparent 8%," + color + " 8% 96%,transparent 96%)",
          backgroundRepeat: "no-repeat",
          backgroundSize: 100 * progress + "% 100%",
          WebkitBoxDecorationBreak: "clone",
        }}
      >
        {value.slice(pos, pos + phrase.length)}
      </span>
      {value.slice(pos + phrase.length)}
    </>
  )
}

export function InstructionSheet({
  style,
  progress,
  items,
  exclude,
}: Direction & { items: string[]; exclude?: number }) {
  return (
    <div>
      {items.map((s, i) => {
        const parts = s.match(/^([^:]{1,20}):\s*(.+)$/u)
        const p = ramp(progress * items.length, i, i + 0.42)
        const draw = ramp(progress * items.length, i + 0.3, i + 0.86)
        const col = style === "tech" ? ice : blue
        const skip = i === exclude
        return (
          <div
            key={i}
            style={{
              opacity: i ? p : 1,
              borderTop: "2px solid " + (style === "tech" ? "#a8defa44" : "#26384530"),
              transform: "translateY(" + (1 - p) * 18 + "px)",
              padding: "27px 0 34px",
            }}
          >
            {parts && (
              <div
                style={{
                  ...label,
                  marginBottom: 15,
                  color: skip ? (style === "tech" ? "#ffa69a" : "#ad4138") : col,
                  textTransform: "uppercase",
                }}
              >
                {parts[1]}
              </div>
            )}
            <span
              style={{
                fontWeight: 610,
                fontSize: s.length > 36 ? 42 : 50,
                WebkitBoxDecorationBreak: "clone",
                background:
                  "linear-gradient(" +
                  (skip ? "#cd4c42" : style === "tech" ? "#265970" : "#ffe092") +
                  ", " +
                  (skip ? "#cd4c42" : style === "tech" ? "#265970" : "#ffe092") +
                  ") 0 " +
                  (skip ? "55%" : "87%") +
                  " / " +
                  100 * draw +
                  "% " +
                  (skip ? "5px" : "27%") +
                  " no-repeat",
              }}
            >
              {parts?.[2] ?? s}
            </span>
          </div>
        )
      })}
    </div>
  )
}

export function ToolSymbol({ name, size }: { name: string; size: number }) {
  const n = name.toLowerCase()
  const tg = /^(telegram|телеграм|tg)$/.test(n)
  const x = /^(x|twitter)$/.test(n)
  const threads = n === "threads"
  const job = /бирж|jobs|freelance/.test(n)
  return (
    <div
      style={{
        ...center,
        width: size,
        height: size,
        flexShrink: 0,
        borderRadius: "50%",
        fontWeight: 700,
        fontSize: size * 0.46,
        color: "white",
        background: tg
          ? "#249fdf"
          : x || threads
            ? "#0a111c"
            : job
              ? "linear-gradient(155deg,#9471ec,#4a35a9)"
              : "linear-gradient(145deg,#239aa9,#17628b)",
        boxShadow: "0 0 0 2px #cde2ff38",
      }}
    >
      {tg ? (
        <svg width="100%" viewBox="0 0 40 40">
          <path
            fill="white"
            d="M7 19 30 10Q32 9 31.5 12L28 30Q27.7 32 25.2 30.5L18 25Q16.5 24 18 22.5L26 15Q26.5 14 25 15L14 22Q13 23 11 22L7 21Q4 20.5 7 19"
          />
        </svg>
      ) : job || threads || x ? (
        <svg
          width="65%"
          viewBox="0 0 44 44"
          fill="none"
          stroke="white"
          strokeWidth="3"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          {job ? (
            <>
              <rect x="4" y="12" width="36" height="26" rx="5" />
              <path d="M15 12V6H29V12M4 23Q22 28 40 23M21 23v6" />
            </>
          ) : threads ? (
            <path d="M36 15Q33 4 22 4C1 4 1 40 22 40C43 40 42 21 24 21C12 21 13 32 21 32C32 32 31 9 16 16" />
          ) : (
            <path strokeWidth="2.6" d="M6 5H15L38 39H29ZM37 5L25 19M19 26L6 39" />
          )}
        </svg>
      ) : (
        Array.from(name.trim())[0]?.toUpperCase()
      )}
    </div>
  )
}

function Switch({ p, dark }: { p: number; dark: boolean }) {
  return (
    <div
      style={{
        position: "relative",
        width: 92,
        height: 50,
        borderRadius: 40,
        background: p > 0.6 ? (dark ? ice : "#21b482") : dark ? "#51637a" : "#bdc9d6",
        flexShrink: 0,
      }}
    >
      <span
        style={{
          position: "absolute",
          left: 6 + 42 * p,
          top: 6,
          width: 38,
          height: 38,
          borderRadius: "50%",
          background: dark && p > 0.6 ? "#0c3544" : "white",
        }}
      />
    </div>
  )
}

export function ToolConnections({ style, items, progress }: Direction & { items: string[] }) {
  const dark = style === "tech"
  const count = items.length
  if (style === "realistic")
    return (
      <div>
        {items.map((s, i) => (
          <div
            key={i}
            style={{
              display: "flex",
              alignItems: "center",
              gap: 25,
              borderBottom: "2px solid #dfe5ec",
              padding: "32px 5px",
            }}
          >
            <ToolSymbol name={s} size={86} />
            <span style={{ flex: 1, fontSize: 46 }}>{s}</span>
            <Switch dark={false} p={ramp(progress * count, i + 0.12, i + 0.79)} />
          </div>
        ))}
      </div>
    )
  const color = dark ? ice : blue
  return (
    <div>
      <svg viewBox="0 0 840 332" width="100%" style={{ display: "block", overflow: "visible" }}>
        {items.map((_, i) => {
          const x = ((i + 0.5) * 840) / count
          const d = "M420 139 C420 255 " + x + " 204 " + x + " 332"
          return (
            <g key={i}>
              <path d={d} stroke={dark ? "#7695ad69" : "#a8b8cb"} strokeWidth={4} fill="none" />
              <path
                d={d}
                pathLength={1}
                strokeDasharray={1}
                strokeDashoffset={1 - ramp(progress * count, i, i + 0.57)}
                stroke={color}
                strokeWidth={6}
                fill="none"
                style={{ filter: dark ? "drop-shadow(0 0 8px #37c6c988)" : undefined }}
              />
            </g>
          )
        })}
        <circle cx="420" cy="85" r="85" fill={dark ? "#184a60" : "#eff5fe"} stroke={color} strokeWidth="3" />
        {[0, 45, 90, 135].map((d) => (
          <ellipse
            key={d}
            cx="420"
            cy="85"
            rx="31"
            ry="60"
            fill="none"
            stroke={color}
            strokeWidth="6"
            transform={"rotate(" + d + " 420 85)"}
          />
        ))}
      </svg>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(" + count + ",minmax(0,1fr))" }}>
        {items.map((s, i) => {
          const k = ramp(progress * count, i + 0.54, i + 0.83)
          return (
            <div key={i} style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 21 }}>
              <div
                style={{
                  borderRadius: "50%",
                  boxShadow: "0 0 " + k * 40 + "px " + color + "50",
                  transform: "scale(" + (1 + 0.09 * Math.sin(k * Math.PI)) + ")",
                }}
              >
                <ToolSymbol name={s} size={114} />
              </div>
              <div
                style={{
                  minHeight: 52,
                  fontSize: Math.max(32, Math.min(39, 1120 / (count * Math.max(1, s.length)))),
                  textAlign: "center",
                  padding: "0 6px",
                }}
              >
                {s}
              </div>
              <Switch p={k} dark={dark} />
            </div>
          )
        })}
      </div>
    </div>
  )
}

export function Pointer({ p, press }: { p: number; press: number }) {
  return (
    <svg
      viewBox="0 0 60 72"
      width="72"
      height="86"
      style={{
        position: "absolute",
        left: "78%",
        top: "57%",
        opacity: ramp(p, 0, 0.24),
        transformOrigin: "0 0",
        transform: "translate(" + 80 * (1 - p) + "px," + 85 * (1 - p) + "px) scale(" + (1 - 0.2 * press) + ")",
        filter: "drop-shadow(0 4px 6px #0005)",
      }}
    >
      <path
        d="M5 5L8 59L22 45L33 66L44 61L32 40L52 39Z"
        fill="#101725"
        stroke="white"
        strokeWidth="4"
        strokeLinejoin="round"
      />
    </svg>
  )
}

function GlassFile({ html }: { html: boolean }) {
  const id = "file" + useId().replace(/:/g, "")
  return (
    <svg width="312" height="340" viewBox="0 0 254 271" style={{ filter: "drop-shadow(-12px 19px 14px #0006)" }}>
      <defs>
        <linearGradient id={id} x2="1" y2="1">
          {["#b6ffff", "#52c2eb", "#2361c2", "#102d6b"].map((c, i) => (
            <stop key={c} stopColor={c} offset={[0, 0.19, 0.6, 1][i]} />
          ))}
        </linearGradient>
      </defs>
      <path
        d="M37 9H153L221 77V237Q221 260 198 260H37Q14 260 14 237V32Q14 9 37 9"
        fill="#1d5b9e"
        stroke="#62adce"
        strokeWidth="2"
      />
      <path
        d="M43 3H159L227 71V231Q227 254 204 254H43Q20 254 20 231V26Q20 3 43 3"
        fill={"url(#" + id + ")"}
        stroke="#d7faff"
        strokeWidth="2"
      />
      <path d="M159 3V51Q159 71 179 71H227" fill="#b9e5ff" />
      {html ? (
        <path
          d="M85 114L47 150L85 185M163 114L201 150L163 185M136 94L111 205"
          stroke="#f3ffff"
          fill="none"
          strokeWidth="13"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      ) : (
        <path
          d="M70 121H174M70 152H174M70 183H135"
          stroke="#f3ffff"
          fill="none"
          strokeWidth="14"
          strokeLinecap="round"
        />
      )}
    </svg>
  )
}

export function DocumentFile({ style, progress: p, body, file }: Direction & { body: string; file: string }) {
  const reveal = ramp(p, 0.23, 0.47),
    press = Math.sin(Math.PI * ramp(p, 0.71, 0.86))
  const real = style === "realistic",
    editorial = style === "editorial"
  const surface: CSSProperties = editorial
    ? {
        background: "#edc881",
        padding: "105px 42px",
        borderRadius: 18,
        boxShadow: shadow,
        transform: "rotate(2deg)",
      }
    : real
      ? {
          display: "flex",
          alignItems: "center",
          padding: "44px 29px",
          gap: 24,
          border: "3px solid #d0deea",
          borderRadius: 32,
          boxShadow: "0 9px 23px #26374219",
        }
      : { ...center, flexDirection: "column", gap: 30 }
  return (
    <div>
      <div
        style={{
          margin: real ? "12px 0 80px 42px" : "18px 0 70px",
          fontSize: 47,
          fontWeight: 540,
          ...(real
            ? { padding: 42, borderRadius: 55, background: "#ecf0f3" }
            : editorial
              ? { ...serif, fontStyle: "italic", fontSize: 52 }
              : { borderLeft: "6px solid " + ice, paddingLeft: 32 }),
        }}
      >
        {body}
      </div>
      <div
        style={{
          opacity: reveal,
          transform: "translateY(" + (1 - reveal) * 72 + "px) scale(" + (1 - press * 0.045) + ")",
        }}
      >
        <div style={{ ...surface, position: "relative" }}>
          {editorial ? (
            <span
              style={{
                position: "absolute",
                top: -36,
                left: 0,
                width: 239,
                height: 59,
                borderRadius: 22,
                background: "#edc881",
              }}
            />
          ) : real ? (
            <svg viewBox="0 0 70 88" width="84" style={{ flexShrink: 0 }}>
              <path d="M4 0H43L67 24V88H4Z" fill={blue} />
              <path d="M43 0V24H67" fill="#a3d8ff" />
              <path d="M17 49H53M17 60H45" stroke="white" strokeWidth="5" />
            </svg>
          ) : (
            <div
              style={{
                transform:
                  "perspective(1250px) rotateY(" +
                  (-25 + 32 * ramp(p, 0.23, 0.8)) +
                  "deg) rotateZ(" +
                  (-8 + 8 * reveal) +
                  "deg)",
              }}
            >
              <GlassFile html={/\.html?$/i.test(file)} />
              <Pointer p={ramp(p, 0.49, 0.74)} press={press} />
            </div>
          )}
          <div
            style={{
              fontSize: file.length > 18 ? 38 : 50,
              fontWeight: 700,
              minWidth: 0,
              ...(editorial
                ? {
                    ...serif,
                    background: paper,
                    color: ink,
                    padding: "35px 22px",
                    textAlign: "center",
                    fontSize: file.length < 14 ? 84 : 52,
                    textDecoration: "underline",
                    textDecorationColor: blue,
                    textUnderlineOffset: 12,
                    textDecorationThickness: 4,
                  }
                : {}),
            }}
          >
            {file}
          </div>
          {(real || editorial) && <Pointer p={ramp(p, 0.49, 0.74)} press={press} />}
        </div>
      </div>
    </div>
  )
}
