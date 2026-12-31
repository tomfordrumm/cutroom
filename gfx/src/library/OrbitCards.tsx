import { useMeasure } from "./useMeasure"
import { AbsoluteFill, OffthreadVideo, useCurrentFrame, useVideoConfig } from "remotion"
import { useLayout, useOverlay } from "../layout"
import type { OverlayProps } from "../types"
import { orbitFace, orbitFrame, orbitPlan, orbitPoint, orbitStage } from "./OrbitCards-model"
import { mix, tint } from "./common"

export function OrbitCards({ props, theme, u, width, height }: OverlayProps) {
  const t = useCurrentFrame()
  const { fps, durationInFrames } = useVideoConfig()
  const layout = useLayout()
  const layer = useOverlay()!
  const plan = orbitPlan(props, durationInFrames / fps)
  const measure = useMeasure(theme.font, plan.items.join(""))
  const resultWidth = useMeasure(theme.font, plan.result, 800)(plan.result)
  const face = orbitFace(layout.faces, layer.from, layer.to, fps, width, height)
  const stage = orbitStage(width, height, layout.captions?.y ?? height - layout.safe.bottom, face)
  const cards = orbitFrame(plan, t / fps, stage)
  const reveal = cards.find(c => c.i === plan.selected)!.open
  const { accent, card, cardForeground: ink } = theme
  const glow = mix("#fff", accent, 52)
  const night = mix("#050c19", accent, 87)
  const ring = (front: boolean) => {
    const points = Array.from({length:81}, (_,i) => {
      const a = Math.PI*(i/80 + (front ? -.5 : .5))
      const { x, y } = orbitPoint(stage, a)
      return [x, y].join(",")
    }).join(" ")
    return <svg style={{position:"absolute",inset:0, opacity:.72*(1-reveal)}} width={width} height={height}>
      <polyline points={points} fill="none" stroke={accent} strokeWidth={18*u} style={{filter:`blur(${12*u}px)`}}/>
      <polyline points={points} fill="none" stroke={glow} strokeWidth={3*u}/>
      <polyline points={points} fill="none" stroke="white" strokeWidth={6*u} strokeDasharray={`${2*u} ${46*u}`} strokeLinecap="round" />
    </svg>
  }
  const renderCard = (c: typeof cards[number]) => {
    const { x, y, z, scale, yaw, roll, pitch, open } = c
    const expand = Math.min(1, open * 1.6)
    const w = 548 + 278 * expand, h = 194 + 78 * open
    const mark = plan.icons[c.i] as keyof typeof shapes
    const lit = mix(accent,night,30 + open*16)
    return <div key={c.i} style={{
      position:"absolute", left:x, top:y, width:w, height:h, opacity:c.opacity,
      transform:`translate(-50%,-50%) scale(${scale}) perspective(930px) rotateZ(${roll}deg) rotateY(${yaw}deg) rotateX(${pitch}deg)`,
      borderRadius:42, background:lit, color:"white",
      boxShadow:`${-yaw*.22}px 10px 0 ${mix(accent,night,58)},0 36px 62px #020b1a99,0 0 42px ${tint(accent,46)},inset 0 0 0 4px #d5f1ffbd, inset 0 6px 12px #fff5`,
      filter: z < 0 ? `brightness(${1+z*.13}) blur(${-z*1.6}px)` : undefined,
      overflow:"hidden",
    }}>
      <div style={{display:"flex",alignItems:"center",justifyContent:"center",gap:25,height:h-144*open}}>
        <svg width={90-26*open} height={90-26*open} viewBox="0 0 48 48" fill="none" stroke={glow} strokeWidth={3.5} strokeLinecap="round" strokeLinejoin="round">
          <path d={shapes[mark]}/>
        </svg>
        <div style={{fontWeight:700,fontSize:Math.min(83-20*open,378/measure(c.label)),whiteSpace:"nowrap"}}>{c.label}</div>
      </div>
      {open > 0 && <div style={{background:card,color:ink,height:144*open,display:"flex",alignItems:"center",justifyContent:"center",overflow:"hidden",whiteSpace:"nowrap",fontWeight:800,fontSize:Math.min(76,745/resultWidth)}}>
        <div style={{transform:`scale(${expand})`}}>{plan.result}</div>
      </div>}
      <AbsoluteFill style={{background:`linear-gradient(112deg,transparent ${24+yaw}%,#ffffff22 ${48+yaw}%,transparent ${57+yaw}%)`}}/>
    </div>
  }
  // Two depth-sorted passes around one continuous alpha video. The host
  // is never remounted when a card changes sides.
  return <AbsoluteFill style={{ overflow:"hidden",background:`radial-gradient(ellipse 66% 46% at 48% 37%,${glow},${mix(accent,night,68)} 54%,${night})` }}>
    {ring(false)}
    {cards.filter(c => c.z < 0).map(renderCard)}
    <OffthreadVideo transparent muted src={String(props.src)} style={{width,height,position:"absolute",top:-stage.lift,objectFit:"cover",filter:`drop-shadow(0 0 ${20*u}px ${tint(glow,46)})`}} />
    <AbsoluteFill style={{background:`linear-gradient(transparent 67%, ${night} 88%)`}}/>
    {ring(true)}
    {cards.filter(c => c.z >= 0).map(renderCard)}
  </AbsoluteFill>
}

const shapes = {
  chat: "M10 6H38Q44 6 44 12V30Q44 36 38 36H24L12 44V36H10Q4 36 4 30V12Q4 6 10 6ZM14 17H34M14 25H25",
  job: "M9 14H39Q44 14 44 19V37Q44 42 39 42H9Q4 42 4 37V19Q4 14 9 14ZM16 14V9Q16 6 19 6H29Q32 6 32 9V14M4 23Q24 33 44 23M24 25V31",
  post:"M8 5H34V38Q34 43 39 43H13Q8 43 8 38ZM39 43Q44 43 44 38V16H34M15 15H27M15 24H27M15 33H22",
  card:"M6 9H42V39H6ZM14 18H34M14 27H24",
}
