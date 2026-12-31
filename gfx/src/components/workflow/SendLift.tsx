import React from "react"
import { useVideoConfig } from "remotion"
import { ramp, type WorkflowAction } from "../workflowMotion"
import { Pointer, Highlight } from "./Objects"
import { blue, ice } from "./Stage"

// The text occupies one box for the entire shot. Hidden suffix preserves line
// wraps and height, so typing cannot bump the incoming message or the button.
export function SendLift({ data, progress: p, typed }: {data: WorkflowAction; progress: number; typed: boolean}) {
  const { fps, durationInFrames } = useVideoConfig()
  const dark = data.workflowStyle === "tech"
  const color = dark ? ice : blue
  const sec = Math.max(0.1, (durationInFrames-1) / fps)
  const lift = ramp(p, 0.64, Math.min(0.83, 0.64 + 0.34/sec))
  const press = Math.sin(Math.PI * ramp(p,0.585,0.685))
  const text = data.text!
  const letters = Array.from(new Intl.Segmenter(undefined,{granularity:"grapheme"}).segment(text),s => s.segment)
  const shown = typed ? Math.floor(letters.length * ramp(p,0.15,0.4)) : letters.length
  const distance = 140
  return <div style={{position:"relative",marginTop:30,paddingBottom:distance+110}}>
    <div style={{position:"absolute",left:0,right:0,bottom:110,height:104,
      borderRadius:56,border:"3px solid "+(dark?"#ffffff39":"#c3d6e8"),
      background:dark?"#0c243b":"#f2f7fc",
      opacity:lift,display:"flex",alignItems:"center",paddingLeft:38}}>
      <div style={{height:44,width:4,background:color}}/>
    </div>
    <div data-moving-cell="" style={{position:"relative",padding:"28px 42px",marginLeft:48,
        fontSize:text.length>72?39:45,lineHeight:1.2,borderRadius:`42px 42px ${42-32*lift}px 42px`,
        background:dark?(lift>0.5?"#145864":"#12384e"):(lift>0.5?"#d3f4e3":"#e6f1ff"),
        color:dark?"white":"#13365a",border:"3px solid "+(dark?"#69dbd733":"#b9d6ed"),
        transform:`translate(${-48*(1-lift)}px, ${distance*(1-lift)}px)`,overflowWrap:"anywhere"}}>
      {shown===letters.length
        ? <Highlight value={text} phrase={data.highlights?.[1]} dark={dark} progress={1} />
        : <>{letters.slice(0,shown).join("")}<span style={{position:"absolute",width:4,height:"1.18em",background:color}}/><span style={{visibility:"hidden"}}>{letters.slice(shown).join("")}</span></>}
    </div>
    <div style={{position:"absolute",right:20,bottom:18,borderRadius:48,
      background:color,color:dark?"#102235":"white",fontSize:38,fontWeight:650,padding:"15px 50px",
      transform:`scale(${1-0.085*press})`,opacity:(1-lift)*ramp(p,0.37,0.46)}}>
      {data.button} ↑<Pointer p={ramp(p,0.41,0.59)} press={press} />
    </div>
  </div>
}
