import { useMeasure } from "./useMeasure"
import { AbsoluteFill, Easing, interpolate, useCurrentFrame, useVideoConfig } from "remotion"
import { useLayout } from "../layout"
import type { OverlayProps, Theme } from "../types"
import { CLAMP, mix, tint } from "./common"
import { focusSlotBox, focusSlotPlan, focusSlotText } from "./FocusSlot-model"

const smooth = Easing.bezier(0.52, 0, 0.18, 1)
const step = (t: number, from: number, to: number) => interpolate(t, [from, to], [0, 1], { ...CLAMP, easing: smooth })

function Emblem({ icon, size, theme }: { icon: string; size: number; theme: Theme }) {
  const ink = theme.cardForeground, blue = theme.accent, soft = mix(blue, theme.card, 27)
  return <svg viewBox="0 0 128 128" width={size} height={size} fill={blue} style={{ display: "block" }}>
    {icon === "design" ? <>
      <rect x={12} y={16} width={66} height={66} rx={16} fill={soft}/>
      <circle cx={83} cy={48} r={31}/>
      <path d="M56 48 94 109H18Z" fill={ink} stroke={ink} strokeLinejoin="round" strokeWidth={8}/>
      <path d="M56 48 77 82H35Z" fill={theme.card} opacity={0.3}/>
    </> : icon === "home" ? <>
      <path d="M15 102V44L50 17 85 44V102Z" fill={soft} stroke={soft} strokeLinejoin="round" strokeWidth={7}/>
      <rect x={30} y={47} width={12} height={17} rx={3} fill={ink}/>
      <path d="M48 106V60L80 34 113 60V106Z" stroke={blue} strokeWidth={8} strokeLinejoin="round"/>
      <path d="M69 110V88A11 11 0 0 1 91 88V110Z" fill={ink}/>
      <path d="M39 64 80 31 121 64" stroke={ink} strokeWidth={9} strokeLinejoin="round" strokeLinecap="round" fill="none"/>
    </> : icon === "paw" ? <g transform="rotate(-12 64 64)">
      <ellipse cx={23} cy={55} rx={12} ry={17} transform="rotate(-22 23 55)" fill={ink}/>
      <ellipse cx={49} cy={31} rx={12} ry={18} fill={ink}/>
      <ellipse cx={80} cy={31} rx={12} ry={18} fill={ink}/>
      <ellipse cx={105} cy={55} rx={12} ry={17} transform="rotate(22 105 55)" fill={ink}/>
      <path d="M64 54C50 54 39 69 29 85C19 102 37 120 52 112Q64 106 76 112C92 120 109 102 99 85C89 69 78 54 64 54Z"/>
    </g> : <>
      {[29,99].map(x => <g key={x} fill={soft}><circle cx={x} cy={42} r={16}/><rect x={x-21} y={65} width={42} height={34} rx={16}/></g>)}
      <circle cx={64} cy={37} r={22} fill={ink}/><path d="M30 105V97A34 34 0 0 1 98 97V105Q64 114 30 105Z"/>
    </>}
  </svg>
}

export function FocusSlot({ props, width, height, theme }: OverlayProps) {
  const { fps, durationInFrames } = useVideoConfig()
  const t = useCurrentFrame() / fps
  const { safe, captions } = useLayout()
  const { title, groups, icons, selected, query, highlight, search, reveal, limit } = focusSlotPlan(props, durationInFrames / fps)
  const { left, top, scale } = focusSlotBox(width, height, safe, limit, props.hideCaptions ? null : captions)
  const measure = useMeasure(theme.displayFont, title + groups.join("") + query)
  const text = focusSlotText(query, highlight, measure)
  const labelSize = Math.min(45, 217 / Math.max(...groups.map(measure)))
  const collapse = step(t, Math.max(0, search - 0.26), search)
  const scan = step(t, search, reveal)
  const enter = step(t, reveal, reveal + Math.min(0.29, (durationInFrames / fps - reveal) * 0.5))
  const underline = step(t, reveal + 0.25, reveal + 0.64)
  const gap = 22, cardWidth = (820 - gap * (groups.length - 1)) / groups.length
  const chrome = { background: theme.card, borderRadius: 35, boxShadow: `0 16px 27px -11px ${tint(theme.foreground, 17)}, inset 0 0 0 2px ${tint(theme.line, 65)}` }
  const selectedColor = mix(theme.accent, theme.cardForeground, 77)
  const pulse = step(t, Math.max(0, search - 0.77), Math.max(0.1, search - 0.47))
  const sweep = 1 - enter
  return <AbsoluteFill style={{ background: theme.background, fontFamily: `"${theme.displayFont}", sans-serif`, fontWeight: 700, color: theme.cardForeground }}>
    <div style={{ position: "absolute", left, top, width: 820, height: 560, transformOrigin: "0 0", transform: `scale(${scale})` }}>
      <div style={{ height: 92, display: "flex", alignItems: "center", justifyContent: "center", fontSize: Math.min(64, 800 / measure(title)), letterSpacing: "-0.03em", whiteSpace: "nowrap", color: theme.foreground }}>{title}</div>
      <div style={{ position: "absolute", left: 0, top: 133, width: 820, height: 388 }}>
        {collapse < 1 && groups.map((group: string, i: number) => {
          const active = selected === i ? pulse : 0
          const x = (gap + cardWidth) * i
          return <div key={i} style={{ ...chrome, position: "absolute", left: x, width: cardWidth, height: "100%", display: "flex", flexDirection: "column", gap: 29, justifyContent: "center", alignItems: "center",
            transform: `translate(${(410 - x - cardWidth / 2) * collapse}px,${-12 * active}px) scale(${1 - collapse * 0.33})`,
            opacity: 1 - step(collapse, 0.02, i === selected ? 0.95 : 0.52), zIndex: i === selected ? 2 : 1 }}>
            <AbsoluteFill style={{ opacity: active, boxSizing: "border-box", borderRadius: 35, border: `5px solid ${theme.accent}` }}/>
            <div style={{ transform: `scale(${1 + active * 0.09})` }}><Emblem icon={icons[i]} theme={theme} size={137}/></div>
            <div style={{ fontSize: labelSize, letterSpacing: "-0.035em", whiteSpace: "nowrap" }}>{group}</div>
          </div>
        })}
        {collapse > 0 && enter < 1 && <AbsoluteFill style={{ opacity: collapse * sweep, justifyContent: "center", alignItems: "center" }}>
          <svg width={820} height={388} style={{ position: "absolute", top: 0, left: 0 }}>
            <rect x={3} y={3} width={814} height={382} rx={33} fill="none" stroke={theme.accent} strokeWidth={5} strokeDasharray="19 14" strokeDashoffset={-scan * 66} strokeLinecap="round"/>
          </svg>
          <svg viewBox="0 0 136 136" width={148} height={148} fill="none" strokeLinecap="round" style={{ opacity: step(collapse, 0.55, 1) * (1 - step(enter, 0, 0.55)), transform: `translate(${-102 * Math.sin(2 * Math.PI * scan)}px,${23 * Math.sin(Math.PI * 3 * scan)}px)` }}>
            <circle cx={55} cy={55} r={41} fill={mix(theme.accent, theme.background, 9)} stroke={theme.accent} strokeWidth={12}/>
            <path d="M86 86 122 122" stroke={theme.foreground} strokeWidth={16}/>
          </svg>
        </AbsoluteFill>}
        {enter > 0 && <AbsoluteFill style={{ ...chrome, opacity: enter, transform: `scale(${0.96 + 0.04 * enter})`, justifyContent: "center", boxSizing: "border-box", padding: "0 48px", gap: 18 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 15, fontSize: Math.min(44, 625 / measure(groups[selected])), color: selectedColor }}><Emblem icon={icons[selected]} theme={theme} size={53}/>{groups[selected]}</div>
          <div style={{ fontSize: text.size, whiteSpace: "nowrap", lineHeight: 1.03, letterSpacing: "-0.035em", transform: `translateY(${(1 - enter) * 22}px)` }}>
            {text.lines.map((line: string, i: number) => {
              const k = highlight ? line.indexOf(highlight) : -1
              return <div key={i}>{k < 0 ? line : <>{line.slice(0, k)}<span style={{ position: "relative" }}>{highlight}
                <svg width="100%" height="0.15em" viewBox="0 0 500 15" preserveAspectRatio="none" style={{ position: "absolute", left: 0, top: "103%", overflow: "visible" }}>
                  <path d="M4 10Q240 -1 496 6" fill="none" stroke={theme.accent} strokeWidth={8} strokeLinecap="round" pathLength={1} strokeDasharray={1} strokeDashoffset={1 - underline}/>
                </svg>
              </span>{line.slice(k + highlight.length)}</>}</div>
            })}
          </div>
        </AbsoluteFill>}
      </div>
    </div>
  </AbsoluteFill>
}
