import React from "react"
import { AbsoluteFill, useCurrentFrame, useVideoConfig } from "remotion"
import { safeArea, useLayout } from "../layout"
import { DirectedWorkflow } from "./workflow/DirectedWorkflow"
import type { OverlayProps, Theme } from "../types"
import { disclosure, joinState, ramp, sameSelection, type WorkflowAction as Action, type Trail } from "./workflowMotion"

type Style = React.CSSProperties
const mix = (a:number,b:number,p:number) => a+(b-a)*p
const row: Style = {display:"flex",alignItems:"center",gap:18}
const stack: Style = {display:"grid",gap:22}
const shadow = "0 15px 44px #11264012,0 3px 8px #11264008"

function Agent({ theme:t, active }: {theme:Theme; active:number}) {
  return <svg viewBox="0 0 64 64" width="64" height="64" style={{flexShrink:0}}>
    <rect width="64" height="64" rx="19" fill={t.accent}/>
    <g stroke={t.accentForeground} strokeWidth="4" fill="none" strokeLinecap="round">
      <path d="M32 23V14M10 33v7m44-7v7" />
      <rect x="17" y="23" width="30" height="25" rx="9" />
      <path d="M27 33v4m10-4v4" strokeWidth="4.5"/>
      <circle cx="32" cy="13" r={3+active*2} fill={t.accentForeground} stroke="none"/>
    </g>
  </svg>
}

function Cursor({ progress, click }: {progress:number; click:number}) {
  return <svg width="61" height="70" viewBox="0 0 36 42" style={{
    position:"absolute", left:"60%", top:"62%", opacity:ramp(progress,0,0.22),
    transformOrigin:"3px 3px", transform:"translate("+(-125*(1-progress))+"px,"+(95*(1-progress))+"px) scale("+(1-click*0.16)+")",
    filter:"drop-shadow(0 3px 4px #102e4826)",
  }}><path d="M3 3 L32 26 L19 26 L25 38 L18 41 L12 28 L3 36 Z" stroke="white" strokeWidth="2" fill="#162233" /></svg>
}

function Paper({color}:{color:string}) {
  return <svg width="42" height="48" viewBox="0 0 42 48" style={{flexShrink:0}} fill="none" stroke={color} strokeWidth="3.5" strokeLinejoin="round" strokeLinecap="round">
    <path d="M6 4H26L36 14V44H6ZM25 4V15H36M13 24H29M13 32H24"/>
  </svg>
}

// A module docks into a matching socket. When the tray closes the four
// modules become the small grid beside the same agent in the results view.
function Modules({tools,t,p,fold,card}:{tools:string[];t:Theme;p:number;fold:number;card:Style}) {
  return <section data-cutroom-inset="24" style={{...card, ...stack, borderColor:t.accent, padding:36, paddingTop:46,
    gap:36,gridTemplateColumns:"repeat(2,minmax(0,1fr))", transformOrigin:"left top",
    transform:"translate("+(fold*11)+"px,"+(-ramp(fold,0.82,1)*112)+"px) scale("+(1-0.932*fold)+")",
    opacity:1-ramp(fold,0.9,1)}}>
    {tools.map((label,i)=>{
      const dock = ramp(p*tools.length,i,i+0.76)
      const on = dock > 0.87
      const bg = on ? t.accent : t.card
      return <div key={i} style={{height:206, border:"3px dashed "+t.line, borderRadius:26, position:"relative", background:t.background}}>
        <div style={{position:"absolute",inset:-3,borderRadius:26,display:"grid",placeContent:"center",justifyItems:"center",
          gap:21,opacity:0.48+dock*0.52, transform:"translateY("+(1-dock)*28+"px)",background:bg,
          color:on?t.accentForeground:t.cardForeground,boxShadow:on?"0 8px 20px #0e6ab41c":undefined}}>
          <span style={{position:"absolute",left:44,top:-17,width:52,height:24,borderRadius:"24px 24px 0 0",background:bg}}/>
          <span style={{width:96,padding:6,borderRadius:36,background:on?t.accentForeground:t.line,boxSizing:"border-box"}}>
            <span style={{display:"block",width:36,height:36,borderRadius:"50%",marginLeft:48*dock,background:on?t.accent:t.mute}}/>
          </span>
          <span style={{fontSize:label.length>10?34:45}}>{label}</span>
        </div>
      </div>
    })}
  </section>
}

function marked(value:string|undefined, phrase:string|undefined, accent:string) {
  const pos = value && phrase ? value.toLowerCase().indexOf(phrase.toLowerCase()) : -1
  if (!value || !phrase || pos < 0) return value
  return <>{value.slice(0,pos)}<span style={{boxShadow:"inset 0 -0.23em "+accent+"55"}}>{value.slice(pos,pos+phrase.length)}</span>{value.slice(pos+phrase.length)}</>
}

export function Workflow(input: OverlayProps) {
  return input.props.workflowStyle ? <DirectedWorkflow {...input}/> : <ClassicWorkflow {...input}/>
}

function ClassicWorkflow({props,width,height,theme:t,u}:OverlayProps) {
  const current = props as Action & {trail?:Trail}
  const {previous:adjacent,prior} = current.trail ?? {}
  const previous = adjacent?.workflowStyle ? undefined : adjacent
  const frame = useCurrentFrame()
  const {durationInFrames,fps} = useVideoConfig()
  const end = Math.max(1,durationInFrames-1)
  const {leaving,exit,enter} = joinState(current,previous,frame/fps,end/fps)
  const {tools,file,source,instruction} = (leaving ? prior : current.trail) ?? {}
  const data = leaving && previous ? previous : current
  const {step,title = "",items=[],body,text,button,sources,highlights} = data
  const p = leaving ? 1 : frame/end
  const visible = leaving ? 1-exit : enter
  const safe = safeArea(width,height)
  const layout = useLayout()
  const top = safe.top + u*10
  const space = (layout.captions?.y ?? height-safe.bottom)-top
  const scale = Math.min(u,space/1060)
  const card:Style = {padding:32, borderRadius:Math.max(28,t.radius),position:"relative",background:t.card,
    color:t.cardForeground,border:"2px solid "+t.line,boxSizing:"border-box",boxShadow:shadow}
  const msg:Style = {...card,padding:"30px 34px",fontSize:47,fontWeight:610}
  const camera = step==="brief" && data.portrait
  const closed = camera ? ramp(p,0.67,0.74) : 1
  const diameter = 440*scale
  const brief = step==="brief"
  const connecting = step==="connect"
  const open = step==="open"
  const sending = step==="send"
  const page = open || sending || step==="reply"
  const fileLabel = file
  const selected = open ? sources?.[0] : source
  const russian = /[а-яё]/i.test(title)
  const titleParts = title.match(/^(\d+[.)])\s*(.+)$/)
  const header:Style = {...row,fontFamily:t.displayFont,fontSize:42,lineHeight:1.13,gap:12,fontWeight:710}
  const heading = <div style={{...header,opacity:previous?.title===current.title ? 1 : visible}}>
    {titleParts ? <span style={{color:t.accent}}>{titleParts[1]}</span> :
      <span style={{width:12,height:40,background:t.accent,borderRadius:8}}/>}
    {titleParts?.[2] ?? title}
  </div>
  const origin = (name?:string) => name && <div style={{...row,gap:10,marginBottom:10,fontSize:30,fontWeight:640,color:t.accent}}>
    <span style={{height:11,width:11,borderRadius:"50%",background:t.accent}}/>{name}
  </div>
  const fade:Style = {opacity:visible,transform:"translateY("+((1-visible)*(leaving?-18:25))+"px)"}
  const attach = leaving && brief && current.step==="connect"
  const activeTools = connecting ? items : tools
  const showAgent = activeTools?.length && !page && !brief
  const fold = connecting && leaving ? exit : 0
  const pulse = connecting ? Math.sin(Math.PI*((ramp(p,0.12,0.83)*items.length)%1)) : 0
  const reached = Math.min((tools?.length??1)-1, Math.floor(Math.max(0,(p-0.09)/0.82)*(tools?.length??1)))
  const list = step==="save" || step==="filter"
  const {rows,body:reveal} = disclosure(p)
  const prefix = open && body?.startsWith(items[0]) && (!highlights?.[0] || body.indexOf(highlights[0]) >= items[0].length) ? items[0] : ""
  const transfer = sameSelection(previous,current)
  const collapse = leaving && transfer ? exit : 0
  const folding = leaving && step==="save" && current.step==="document"
  const opening = leaving && step==="document" && current.step==="open"
  // Reserve the header in normal flow. Collapse its siblings instead of
  // guessing a pixel offset for the file (commands can wrap to several lines).
  const dock = opening ? ramp(exit,0.07,1) : 0
  const compact = tools && tools.join("").length>28
  const reply = sending ? 1 : ramp(p,0.02,0.19)
  const clickAt = sending ? 0.65 : 0.76
  const click = ramp(p,clickAt-0.06,clickAt)-ramp(p,clickAt,clickAt+0.08)
  const sent = sending && p>=clickAt+0.04
  const leading = brief ? (camera ? mix(470,215,ramp(p,0.74,0.83)) : 190) : page ? 54 : mix(124,54,dock)
  const carryAgent = previous && ["connect","filter","save"].includes(previous.step) && ["filter","save","document"].includes(current.step)
  return <AbsoluteFill style={{background:camera && closed<1?"transparent":t.background,fontFamily:t.font,color:t.foreground}}>
    {camera && closed<1 && <>
      <div style={{position:"absolute",top,left:(width-diameter)/2,width:diameter,height:diameter,borderRadius:"50%",
        boxSizing:"border-box",border:8*scale+"px solid "+t.card,boxShadow:"0 0 0 "+height*3+"px "+t.background}}/>
      <AbsoluteFill style={{background:t.background,opacity:closed}}/>
    </>}
    <div style={{position:"absolute",left:width/2,top:top+space/2,transform:"translate(-50%, -50%) scale("+scale+")",
      width:824,height:1060,boxSizing:"border-box",paddingTop:leading,fontSize:47,fontWeight:700,lineHeight:1.18,overflowWrap:"anywhere"}}>
      {heading}
      <div style={{...stack,marginTop:30,gap:22*(1-dock)}}>
        {brief && <section data-cutroom-inset="22" style={{...card,...stack,...fade,opacity:attach ? 1-exit*0.5 : visible,transformOrigin:"right top",
          transform:attach ? "translate("+(-exit*26)+"px,"+(-exit*20)+"px) scale("+(1-exit*0.78)+")" : fade.transform,padding:25,gap:10,fontSize:37}}>
          {items.map((s,i)=>{
            const colon = s.indexOf(":")
            const on = i===Math.min(items.length-1,Math.floor(ramp(p,0.18,0.88)*items.length))
            return <div key={i} style={{padding:"12px 16px",borderRadius:14,fontWeight:500,background:on?t.accent+"20":undefined,
              boxShadow:on?"inset 6px 0 "+t.accent:undefined}}>
              {colon>0?<><strong>{s.slice(0,colon+1)}</strong>{s.slice(colon+1)}</>:s}
            </div>
          })}
        </section>}
        {showAgent && <div style={{height:118*(1-dock),overflow:dock?"hidden":undefined}}>
          <div style={{...card,...row,height:118,padding:"22px 26px",gap:14,borderColor:t.accent,
          opacity:carryAgent || (connecting && instruction) ? 1 : visible}}>
          <Agent theme={t} active={pulse}/>
          <span style={{fontSize:40}}>{russian?"Агент":"Agent"}</span>
          {connecting && instruction &&
            <span style={{...row,marginLeft:"auto",fontSize:32,color:t.accent,opacity:1-fold}}>
              <Paper color={t.accent}/>{russian?"Инструкция":"Brief"} ✓
            </span>}
          {!connecting && tools && <div style={{...row,flex:1,justifyContent:"flex-end",gap:8,minWidth:0,opacity:!leaving && previous?.step==="connect"?enter:1}}>
            {tools.map((s,i)=>{
              const active = step==="filter" && i===reached
              return <span key={i} style={{fontSize:compact?24:29,borderRadius:26,padding:compact?"10px":"12px 13px",maxWidth:"100%",overflowWrap:"anywhere",
                background:active?t.accent:t.background,color:active?t.accentForeground:t.foreground}}>{s}</span>
            })}
          </div>}
        </div></div>}
        {connecting && <div style={{opacity:leaving?1:enter}}>
          <Modules tools={items} t={t} p={ramp(p,0.13,0.83)} fold={fold} card={card}/>
        </div>}
        {list && <div style={{...stack,...(transfer?{}:fade),gap:22*(1-collapse),
          ...(folding ? {transformOrigin:"center bottom", transform:"scale("+(1-exit*0.32)+")"} : {})}}>
          {items.map((item,i)=>{
            const reject = step==="filter" && !i
            const save = step==="save"
            const done = save && transfer && !i ? 1 : save ? ramp(p*items.length,i*0.79+0.12,i*0.79+0.62)
              : reject ? ramp(p,0.53,0.64) : ramp(p,0.65,0.79)
            return <div key={i} style={reject && collapse ? {display:"grid",gridTemplateRows:(1-collapse)+"fr",opacity:1-collapse} : {}}>
              <div style={{minHeight:0,overflow:reject && collapse?"hidden":undefined}}>
              <article data-cutroom-inset="21" style={{...card,...row,padding:"26px 30px",
              borderColor:!reject && done>0.6?t.accent:t.line, opacity:reject?1-0.5*done:save?done:1,
              transform:"translateY("+(save?(1-done)*43:0)+"px)"}}>
              <div style={{flex:1}}>{origin(sources?.[i])}
                <span style={{position:"relative",textDecoration:reject && done>0.4?"line-through":undefined}}>{item}</span>
              </div>
              <span style={{color:reject?t.mute:t.accent,opacity:done,fontSize:44}}>{reject?"×":"✓"}</span>
              </article>
              </div>
            </div>
          })}
        </div>}
        {step==="document" && <div style={{...stack,...(opening?{}:fade),gap:46*(1-dock),marginTop:18*(1-dock)}}>
          <div style={{display:"grid",gridTemplateRows:(1-dock)+"fr",opacity:opening?1-ramp(exit,0,0.35):1}}>
            <div style={{minHeight:0,overflow:dock?"hidden":undefined}}>
              <div style={{...msg,marginLeft:78,background:t.accent,color:t.accentForeground}}>{body}</div>
            </div>
          </div>
          <div style={{...card,...row,gap:mix(28,13,dock),padding:mix(35,5,dock),opacity:ramp(p,0.24,0.42),
            borderColor:dock>0.6?"transparent":t.accent,boxShadow:dock>0.6?"none":shadow,
            background:dock>0.6?"transparent":t.card,color:dock>0.6?t.mute:t.cardForeground,
            fontSize:mix(47,32,dock),fontWeight:mix(700,600,dock),
            transform:"translateY("+((1-ramp(p,0.24,0.43))*56)+"px) scale("+(1-click*0.04)+")"}}>
            <span style={{...row,background:dock>0.6?"transparent":t.accent+"16",padding:19*(1-dock),borderRadius:18}}>
              <Paper color={t.accent}/>
            </span>
            <span>{text}</span>
            <Cursor progress={opening?1-exit:ramp(p,0.54,0.75)} click={click}/>
          </div>
        </div>}
        {page && <div style={{...stack,gap:19}}>
          {fileLabel && <div style={{...row,gap:13,fontSize:32,fontWeight:600,color:t.mute,padding:"7px"}}>
            <Paper color={t.accent}/>{fileLabel}
          </div>}
          <div style={{...stack,...fade,gap:19}}>
          <article data-cutroom-inset="22" style={{...msg,borderColor:t.accent}}>
            {origin(selected)}
            {open && !body?.startsWith(items[0]) &&
              <strong style={{display:"block",marginBottom:reveal*14}}>{items[0]}</strong>}
            {prefix}
            {open && rows>0 ? (!prefix && body?.startsWith(items[0]) && items[0]) :
              <span style={{opacity:open?reveal:1}}>{marked(body?.slice(prefix.length),highlights?.[0],t.accent)}</span>}
          </article>
          {open && rows>0 && <div style={{...stack,opacity:rows}}>
            {items.slice(1).map((s,i)=><div key={i} style={{...card,
              transform:"translateY("+((i+1)*(1-rows)*42)+"px)"}}>{origin(sources?.[i+1])}{s}</div>)}
          </div>}
          {!open && <>
            <article data-cutroom-inset="22" style={{...msg,marginLeft:36,opacity:reply,
              background:sent?t.accent:t.card,color:sent?t.accentForeground:t.cardForeground,
              transform:"translateY("+((1-reply)*36)+"px)"}}>
              {marked(text,highlights?.[1],t.accent)}{sent && " ✓"}
            </article>
            <div style={{position:"relative",justifySelf:"end",opacity:sent?0:sending?1:ramp(p,0.48,0.68),
              padding:"23px 42px",borderRadius:60,background:t.accent,color:t.accentForeground,fontSize:39,
              transform:"scale("+(1-click*0.06)+")"}}>
              {button} ↑
              {sending && <Cursor progress={ramp(p,0.07,0.64)} click={click}/>}
            </div>
          </>}
          </div>
        </div>}
      </div>
    </div>
  </AbsoluteFill>
}
