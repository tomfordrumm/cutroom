import React, { type ReactNode, type CSSProperties } from "react"
import { useCurrentFrame, useVideoConfig } from "remotion"
import { ramp, sceneFocus, keepUnits, rowPriority, revealOffset, type SceneItem, type WorkflowStyle } from "../workflowMotion"
import { blue, ice, serif, center, shadow } from "./Stage"
import { ScenePicture } from "./ScenePicture"

type Design = { style: WorkflowStyle }
type Mark = NonNullable<SceneItem["mark"]>

export function InkMark({
  mark,
  progress,
  style,
  children,
}: Design & { mark?: Mark; progress: number; children: ReactNode }) {
  const dark = style === "tech",
    ring = mark === "ring",
    strike = mark === "strike"
  const color = strike ? (dark ? "#ffa08e" : "#c63728") : dark ? ice : blue
  if (!mark) return <>{children}</>
  if (ring)
    return (
      <span style={{ position: "relative", display: "inline-block", maxWidth: "100%" }}>
        {children}
        <svg
          viewBox="0 0 360 128"
          preserveAspectRatio="none"
          style={{ position: "absolute", inset: "-26% -7%", width: "114%", height: "153%", overflow: "visible" }}
        >
          <path
            d="M303 17C205 4 12 0 8 66C1 139 346 144 352 67Q356 4 190 9"
            fill="none"
            stroke={color}
            pathLength={1}
            strokeDasharray={1}
            strokeDashoffset={1 - progress}
            strokeWidth={4}
            strokeLinecap="round"
            transform="rotate(-2 180 64)"
          />
        </svg>
      </span>
    )
  const highlight = mark === "highlight"
  const paint = highlight ? (dark ? "#1b666b" : "#ffdf78") : color
  return (
    <span
      style={{
        WebkitBoxDecorationBreak: "clone",
        backgroundImage: strike && progress === 1 ? "none" : "linear-gradient(" + paint + "," + paint + ")",
        backgroundRepeat: "no-repeat",
        backgroundSize: 100 * progress + "% " + (highlight ? "93%" : strike ? "0.105em" : "0.075em"),
        backgroundPosition: "0 " + (strike || highlight ? "55%" : "99%"),
        textDecoration: strike && progress >= 1 ? "line-through" : "none",
        textDecorationColor: paint,
        textDecorationThickness: ".085em",
      }}
    >
      {children}
    </span>
  )
}

type ElementProps = Design & {
  item: SceneItem
  seconds: number
  columns?: number
  pictureSize?: number
  maximum?: number
  focus?: number
  offset?: number
  priority?: ReturnType<typeof rowPriority>
  dim?: number
}
export function SceneElement({
  style,
  item,
  seconds,
  columns = 1,
  pictureSize = 232,
  maximum = 1,
  focus = 0,
  priority = "default",
  offset = 0,
  dim = 0,
}: ElementProps) {
  const { kind = "text", text, label, picture, scale = 1, mark, at = 0, markAt = at } = item
  const dark = style === "tech",
    editorial = style === "editorial"
  const accent = dark ? ice : blue
  const enter = at === 0 ? 1 : ramp(seconds, at, at + 0.24)
  const draw = ramp(seconds, markAt, markAt + 0.36)
  const chat = kind === "ask" || kind === "answer",
    ask = kind === "ask",
    note = kind === "note"
  const hero = kind === "hero",
    short = text.length <= 12
  const baseSize = chat
    ? columns > 1
      ? 39
      : text.length > 45
        ? 43
        : 48
    : hero
      ? Math.min(columns === 1 ? 146 : 78, Math.max(52, Math.round(1350 / (columns * Math.max(1, text.length)))))
      : columns === 1
        ? short
          ? 75
          : text.length > 35
            ? 47
            : 54
        : columns === 2
          ? short
            ? 55
            : text.length > 19
              ? 39
              : 45
          : item.id ? (short ? 43 : 39) : 36
  const primary = priority === "primary", support = priority === "support"
  // Keep numerical comparisons legible. In particular don't turn a full
  // width answer into fine print when the question receives emphasis.
  const textSize = priority === "default" ? baseSize
    : chat ? columns > 1 ? 41 : text.length > 38 ? (primary ? 49 : 45) : (primary ? 58 : 50)
    : hero && support ? Math.min(baseSize, 88)
    : hero && columns === 2 ? Math.min(87, Math.max(50, Math.floor(550 / Math.max(1, text.length))))
    : columns === 3 ? (short ? 47 : 40)
    : Math.round(baseSize * (primary ? 1.13 : support ? 0.88 : 1))
  const bg = dark ? (ask ? "#224969" : "#104653") : ask ? "#dcecff" : note ? "#ffedab" : "#fffefa"
  const face: CSSProperties = {
    position: "relative",
    boxSizing: "border-box",
    maxWidth: "100%",
    minWidth: 0,
    ...(chat || note
      ? {
          padding: columns > 1 ? "28px 22px" : note ? "29px 44px" : "33px 40px",
          background: bg,
          boxShadow: editorial ? shadow : dark ? "inset 0 0 0 2px #cceeff33" : "0 9px 22px #1a30461c",
          borderRadius: editorial ? 6 : chat ? (ask ? "36px 36px 5px 36px" : "36px 36px 36px 5px") : 25,
          transform: editorial ? "rotate(" + (note ? -2 : ask ? 1 : -0.65) + "deg)" : undefined,
          width: chat ? (columns > 1 ? "100%" : "93%") : "fit-content",
        }
      : { width: "100%", padding: "0 16px" }),
  }
  return (
    <div
      data-scene-id={item.id}
      data-moving-cell={priority !== "default" ? "" : undefined}
      style={{
        display: "flex",
        flexDirection: "column",
        alignItems: chat ? (ask ? "flex-end" : "flex-start") : "center",
        minWidth: 0,
        opacity: enter * (1 - 0.35 * dim),
        zIndex: focus > 0 ? 2 : undefined,
        transform:
          (offset && enter ? "translateX(calc((100% + 23px) * " + offset + ")) " : "") +
          "translateY(" + (1 - enter) * 36 + "px) scale(" + (1 + focus * (columns > 1 ? 0.095 : 0.063)) + ")",
        textAlign: chat ? "left" : "center",
      }}
    >
      {picture && (
        <div style={{ ...center, height: pictureSize, alignItems: "flex-end", marginBottom: item.id ? 22 : 34 }}>
          <div data-scene-picture="" style={{ display: "flex" }}>
            <ScenePicture picture={picture} size={pictureSize * scale} style={style} />
          </div>
        </div>
      )}
      <div data-scene-copy={kind + "-" + columns} style={{ width: face.width, maxWidth: "100%" }}>
        <div style={{ ...face, width: "100%" }}>
          {editorial && note && (
            <div
              style={{
                position: "absolute",
                width: 106,
                height: 32,
                background: "#e1d3b499",
                top: -18,
                left: "38%",
                transform: "rotate(4deg)",
              }}
            />
          )}
          {label && (
            <div
              style={{
                fontWeight: 650,
                fontSize: columns === 3 ? 26 : 32,
                color: accent,
                letterSpacing: "-.01em",
                marginBottom: mark === "ring" ? 29 : 12,
              }}
            >
              <InkMark mark={item.markTarget === "label" ? mark : undefined} style={style} progress={draw}>
                {label}
              </InkMark>
            </div>
          )}
          <div
            style={{
              fontSize: textSize,
              fontWeight: hero || primary ? 780 : support ? 570 : 630,
              lineHeight: 1.13,
              whiteSpace: priority !== "default" && hero && short && /^\d/.test(text) ? "nowrap" : undefined,
              textWrap: "balance",
              fontVariantNumeric: "tabular-nums",
              ...(editorial && !chat ? serif : {}),
              ...(hero ? { letterSpacing: "-.04em" } : {}),
            }}
          >
            <InkMark mark={item.markTarget === "label" ? undefined : mark} style={style} progress={draw}>
              {item.id || priority !== "default" ? keepUnits(text) : text}
            </InkMark>
          </div>
          {kind === "bar" && (
            <div
              style={{ height: 32, marginTop: 18, background: dark ? "#ffffff20" : "#19355618", borderRadius: 8 }}
            >
              <div
                style={{
                  height: "100%",
                  borderRadius: 8,
                  background: accent,
                  width: 100 * ((item.value ?? 0) / (maximum || 1)) * ramp(seconds, at, at + 0.48) + "%",
                }}
              />
            </div>
          )}
        </div>
      </div>
    </div>
  )
}

// The complete grid participates in layout from frame zero. Seeking and
// revealing an item never changes the row height or a shared bar axis.
export function SceneRows({ style, rows, seconds, lead }: Design & {
  rows: SceneItem[][]; seconds?: number; lead?: number
}) {
  const frame = useCurrentFrame(),
    { fps, durationInFrames } = useVideoConfig()
  const t = seconds ?? frame / fps
  const focus = sceneFocus(rows.flat(), t, (durationInFrames - 1) / fps)
  const maximum = Math.max(0, ...rows.flatMap((row) => row.map((i) => (i.kind === "bar" ? (i.value ?? 0) : 0))))
  const pictured = rows.filter((row) => row.some((i) => i.picture)).length
  return (
    <div
      style={{
        display: "flex",
        flexDirection: "column",
        gap: rows.length > 3 ? 36 : 55,
        minHeight: 920,
        justifyContent: lead === undefined && rows[0].some((i) => i.picture) && rows.length > 1 ? "flex-start" : "center",
      }}
    >
      {rows.map((row, i) => {
        const priority = rowPriority(lead, i)
        const offset = lead === undefined ? 0 : revealOffset(row, t)
        const size = Math.min(
          row.length === 3 ? 210 : row.length === 2 ? 313 : 420,
          pictured > 2 ? 191 : pictured === 2 ? 235 : 410,
        )
        const pictureSize = priority === "default" ? size
          : priority === "peer" && pictured > 1 ? Math.min(size, 210)
          : Math.min(Math.round(size * (priority === "support" ? 0.8 : 1.12)), row.length === 3 ? 230 : 450)
        return (
          <div
            key={i}
            style={{
              display: "grid",
              alignItems: "center",
              gridTemplateColumns: "repeat(" + row.length + ",minmax(0,1fr))",
              gap: 23,
            }}
          >
            {row.map((item, j) => (
              <SceneElement
                key={j}
                item={item}
                columns={row.length}
                style={style}
                seconds={t}
                focus={focus?.item === item ? focus.amount : 0}
                dim={focus && focus.item !== item ? focus.amount : 0}
                priority={priority}
                offset={offset}
                pictureSize={pictureSize}
                maximum={maximum}
              />
            ))}
          </div>
        )
      })}
    </div>
  )
}
