import { AbsoluteFill, OffthreadVideo, useCurrentFrame, useVideoConfig } from "remotion"
import { useLayout, useOverlay } from "../layout"
import type { DepthProps } from "../types"
import { mix, tint, useStage } from "./common"
import { depthPlan, depthStage, flybyFrame, headlineFrame } from "./depth-model"
import { useMeasure } from "./useMeasure"

const symbols = {
  mail: "M5 10H43V38H5ZM5 11L24 26L43 11M5 37L18 22M43 37L30 22",
  job: "M5 14H43V40H5ZM16 14V8H32V14M5 23Q24 31 43 23M24 24V30",
  check: "M7 25L19 37L41 11",
  search: "M35 21A14 14 0 1 1 7 21A14 14 0 1 1 35 21M31 31L43 43",
}

export type TicketProps = {
  text: string
  icon?: keyof typeof symbols
  pose: ReturnType<typeof flybyFrame>
  children?: React.ReactNode
}

/** The local plane uses 1080-unit coordinates. Scale after perspective so
 * preview and export have identical projected corners, including the yaw. */
export function FlybyTicket({ text, icon = "mail", pose, children }: TicketProps) {
  const { theme, display } = useStage()
  const { x, y, z, width, height, scale, open, yaw, roll, pitch } = pose
  const { accent, accentForeground, card, cardForeground } = theme
  const measure = useMeasure(theme.displayFont, text, 800)
  const rim = mix(accent, "#060f22", 55)
  const light = mix(accent, "#fff", 76)
  return <div style={{
    position: "absolute", left: x, top: y, width, height,
    transform: `translate(-50%, -50%) scale(${scale}) perspective(1050px) rotateZ(${roll}deg) rotateY(${yaw}deg) rotateX(${pitch}deg)`,
    borderRadius: 42, overflow: "hidden", background: card, color: cardForeground,
    boxShadow: `${-.19*yaw}px 9px 0 ${rim}, ${-.39*yaw}px ${22+9*z}px ${42+11*z}px #03102c64`,
    filter: z < 0 ? `brightness(${1+.16*z}) blur(${-2*z}px)` : undefined,
  }}>
    <div style={{
      position: "absolute", left: 178, height, width: 548, display: "grid", placeItems: "center",
      whiteSpace: "nowrap", fontFamily: display, fontWeight: 800, letterSpacing: "-.035em",
      fontSize: Math.min(93, 512 / measure(text)), opacity: Math.min(1, 2 * open),
      transform: `translateX(${-218 * (1-open)}px) scale(${open})`,
    }}>{text}</div>
    <div style={{
      position: "absolute", width: 246 - open * 70, height, display: "grid", placeItems: "center",
      color: accentForeground, background: `linear-gradient(145deg, ${light}, ${accent} 52%, ${rim} 145%)`,
    }}>
      {children ?? <svg width={110} height={110} viewBox="0 0 48 48" fill="none" stroke="currentColor"
        strokeLinecap="round" strokeLinejoin="round" strokeWidth={3.5}>
        <path d={symbols[icon]}/>
      </svg>}
    </div>
    <AbsoluteFill style={{
      boxShadow: "inset 0 0 0 4px #ffffff94, inset 0 9px 16px #ffffff36",
      background: `linear-gradient(118deg, transparent ${19+yaw}%, #ffffff36 ${36+yaw}%, transparent ${43+yaw}%)`,
      borderRadius: 42,
    }}/>
  </div>
}

export type HeadlineProps = { text: string; band: number; pose: ReturnType<typeof headlineFrame> }

/** Put this plane before the alpha video in painter's order. */
export function BehindHeadline({ text, band, pose }: HeadlineProps) {
  const { width, display, theme, u } = useStage()
  const { safe } = useLayout()
  const measure = useMeasure(theme.displayFont, text, 900)
  const size = Math.min(band * .96, (width - safe.left - safe.right) / measure(text))
  return <div style={{
    position: "absolute", left: "50%", top: pose.y, color: theme.foreground, whiteSpace: "nowrap",
    fontSize: size, fontFamily: display, fontWeight: 900, letterSpacing: "-.012em", lineHeight: 1,
    textShadow: `0 ${5*u}px 0 ${tint(theme.accent, 38)}, 0 ${12*u}px ${30*u}px ${tint(theme.foreground, 17)}`,
    opacity: pose.opacity,
    transform: pose.pitch === 0 ? "translate(-50%, -50%)"
      : `translate(-50%, -50%) scale(${pose.scale}) perspective(${1200*u}px) rotateX(${pose.pitch}deg)`,
  }}>{text}</div>
}

/** One continuous matte. A ticket changes sides without moving/remounting
 * the decoder. Props are validated in the worker before a render starts. */
export function MatteDepth(props: DepthProps) {
  const { fps, width, height, theme, u } = useStage()
  const layout = useLayout()
  const layer = useOverlay()
  const { durationInFrames } = useVideoConfig()
  const time = useCurrentFrame() / fps
  const from = layer?.from ?? 0
  const to = layer?.to ?? durationInFrames
  const stage = depthStage(layout, from, to, props.matte, props.depth)
  if (!props.src || !stage) return null
  const { at, text } = depthPlan(props, (to - from) / fps)
  const flight = props.depth === "flyby"
  const pose = flight ? flybyFrame(stage, time, at, props.direction) : null
  const ticket = pose && flight ? <FlybyTicket pose={pose} icon={props.icon} text={text}/> : null
  // Sample the trajectory analytically: the trail straddles the two depth
  // planes at a crossing, even when frames are rendered out of order.
  const trail = flight && time < at ? Array.from({ length: 14 }, (_, i) => {
    const t = time - .016 * (i + 1)
    const point = flybyFrame(stage, t, at, props.direction)
    return { ...point, strength: (1 - i / 14) * Math.min(1, Math.max(0, t * 5), (at - time) * 5) }
  }) : []
  const pass = (front: boolean) => <AbsoluteFill>
    {trail.map(({ x, y, z, strength, scale }, i) => (z >= 0) === front && <div key={i} style={{
      position: "absolute", left: x, top: y, transform: "translate(-50%, -50%)",
      width: 14 * scale * strength, height: 14 * scale * strength, borderRadius: "50%",
      background: theme.accent, opacity: strength, boxShadow: `0 0 ${7*u}px ${theme.accent}`,
    }}/>)}
    {pose && (pose.z >= 0) === front && ticket}
  </AbsoluteFill>
  const drift = pose?.drift ?? 0
  const { background, accent, foreground } = theme
  const halo = mix(accent, background, 36)
  const shade = mix(accent, background, 9)
  return <AbsoluteFill style={{ overflow: "hidden", background }}>
    <AbsoluteFill style={{
      background: `radial-gradient(ellipse 66% 43% at calc(50% + ${drift}px) 42%, ${halo}, ${shade} 72%, ${background})`,
    }}/>
    {pose && <svg width={width} height={height} style={{ position: "absolute", left: drift, top: 0 }}>
      {[.38, .44, .50].map((r, i) => <ellipse key={r} cx={width / 2} cy={height * .38} rx={width * r} ry={width * r}
        stroke={tint(accent, 36 - 9 * i)} strokeWidth={(i === 0 ? 5 : 2) * u} fill="none" />)}
    </svg>}
    {props.depth === "headline" && <BehindHeadline text={text} band={stage.band!} pose={headlineFrame(stage, time, at)}/>}
    {pass(false)}
    <OffthreadVideo transparent muted src={props.src} style={{
      position: "absolute", top: stage.shift, width, height, objectFit: "cover",
      filter: `drop-shadow(${8*u-drift*.46}px ${15*u}px ${24*u}px ${tint("#081631", 35)})`,
    }}/>
    {stage.shift < 0 && <AbsoluteFill style={{
      background: `linear-gradient(transparent 71%, ${mix(foreground, "#060c17", 14)} 88%)`,
    }}/>}
    {pass(true)}
  </AbsoluteFill>
}
