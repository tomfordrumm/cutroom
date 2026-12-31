import type { PlacedOverlay } from "../types"

export type WorkflowStyle = "realistic" | "editorial" | "tech"

export type SceneItem = {
  id?: string
  focusAt?: number
  kind?: "text" | "hero" | "note" | "ask" | "answer" | "bar"
  text: string
  label?: string
  picture?: "bag" | "box" | "bottle" | "sheet" | `pack:${string}`
  scale?: number
  markTarget?: "label"
  mark?: "ring" | "underline" | "strike" | "highlight"
  at?: number
  markAt?: number
  value?: number
}

export type WorkflowAction = {
  rows?: SceneItem[][]
  workflowStyle?: WorkflowStyle
  names?: string[]
  exclude?: number
  step: "brief" | "connect" | "filter" | "save" | "document" | "open" | "reply" | "send" | "compose"
  title?: string
  lead?: number
  items?: string[]
  body?: string
  text?: string
  button?: string
  lift?: boolean
  portrait?: boolean
  sources?: string[]
  highlights?: string[]
}
type Action = WorkflowAction

type Context = {
  tools?: string[]
  instruction?: boolean
  file?: string
  source?: string
  name?: string
}

export type Trail = Context & { previous?: Action; prior?: Context; reply?: Action }

// Only adjacent actions share an object. A gap or a new brief starts from scratch.
// Do not carry prior messages into an unrelated thread.
export function workflowTrails(layers: PlacedOverlay[]) {
  const trails = new Map<string, Trail>()
  const rows = layers.filter(o => o.type === "workflow").sort((a,b) => a.from - b.from)
  for (const [i, row] of rows.entries()) {
    const prior = rows[i-1]
    const action = row.props as Action
    // Reserve the upcoming answer's space before opening the message, even
    // when the sequence starts directly on the inbox.
    const next = rows[i+1]
    const reply = next?.props as Action | undefined
    if (action.workflowStyle && action.step === "open" && next?.from === row.to &&
        reply?.step === "reply" && reply.workflowStyle === action.workflowStyle && reply.body === action.body)
      trails.set(row.id, {reply})
    if (!prior || prior.to !== row.from || action.step === "brief") continue
    const previous = prior.props as Action
    const before = trails.get(prior.id)
    const trail: Trail = { ...trails.get(row.id), previous, prior: before && {
      tools:before.tools, instruction:before.instruction, file:before.file, source:before.source, name:before.name,
    }}
    if (action.step === "connect") trail.instruction = previous.step === "brief"
    if (["filter", "save", "document"].includes(action.step)) {
      trail.tools = previous.step === "connect" ? previous.items : before?.tools
    }
    if (action.step === "open" && previous.step === "document") trail.file = previous.text
    if ((action.step === "reply" || action.step === "send") && previous.body === action.body) {
      trail.file = before?.file
      trail.name = previous.step === "open" ? previous.names?.[0] : before?.name
      trail.source = previous.step === "open" ? previous.sources?.[0] : before?.source
    }
    trails.set(row.id, trail)
  }
  return trails
}

export function ramp(x: number, a: number, b: number) {
  const p = Math.min(1, Math.max(0, (x-a)/(b-a)))
  return p*p*(3-2*p)
}

// Animate a single text plane through a join. Never crossfade two sets of
// glyphs, even at a fractional frame, when seeking or rendering a still.
export function joinState(action: Action, previous: Action | undefined, seconds: number, duration: number) {
  const continuing = previous && previous.body === action.body && (
    (action.step === "reply" && previous.step === "open") ||
    (action.step === "send" && previous.step === "reply" && action.text === previous.text))
  if (!previous || continuing) return { leaving:false, exit:0, enter:1 }
  const p = seconds / Math.min(0.39, duration * 0.32)
  return { leaving:p < 0.59, exit:ramp(p,0.26,0.59), enter:ramp(p,0.59,1) }
}

// Keep the first item on screen if the opened message starts with its subject.
// The other rows leave before any more text is revealed.
export function disclosure(p: number) {
  return { rows:1-ramp(p,0.27,0.35), body:ramp(p,0.35,0.455) }
}

export function sameSelection(previous:Action | undefined, current:Action) {
  if (previous?.step !== "filter" || current.step !== "save") return false
  const label = current.items?.[0]
  return Boolean(label && previous.items?.[1]?.startsWith(label) &&
    previous.sources?.[1] === current.sources?.[0] && previous.names?.[1] === current.names?.[0])
}

// A new reveal or unrelated object is a cut. Match by identity, not by
// grid position. Repeated icons can represent different things.
export function sharedItems(previous:Action | undefined, current:Action) {
  const matches = new Map<string,"picture" | "cell">()
  if (previous?.step !== "compose" || current.step !== "compose" ||
      previous.workflowStyle !== current.workflowStyle) return matches
  const typography = (i:SceneItem) => !i.label && (!i.kind || i.kind === "text" || i.kind === "hero")
  const byId = new Map(previous.rows?.flat().map(i=>[i.id,i] as const))
  for (const item of current.rows?.flat() ?? []) {
    if (!item.id || item.at) continue
    const old = byId.get(item.id)
    if (!old || old.picture !== item.picture) continue
    if (item.picture) matches.set(item.id,"picture")
    // A word can lead the first scene and become a peer in the next.
    // Keep containers (notes, answers, bars) distinct from plain type.
    else if (item.text === old.text && item.label === old.label &&
      (item.kind === old.kind || (typography(item) && typography(old))))
      matches.set(item.id,"cell")
  }
  return matches
}

// A single, short, reversible emphasis. Clamp it to the next cue and
// the last frame so that a join always starts from the actual resting pose.
export function sceneFocus(items:SceneItem[], seconds:number, end:number) {
  let active:SceneItem | undefined
  let next = end
  for (const item of items) {
    const at = item.focusAt
    if (at === undefined) continue
    if (at > seconds) next = Math.min(next, at)
    else if (!active || active.focusAt! < at) active = item
  }
  if (!active || seconds >= end) return null
  const start = active.focusAt!
  const t = (seconds-start)/Math.min(1.42,next-start)
  if (t >= 1) return null
  return { item:active, amount:ramp(t,0,.26)*(1-ramp(t,.66,1)) }
}

type Box = {left:number;top:number;width:number;height:number}

// Offsets are measured in screen pixels and applied in the destination
// element's own units. Use uniform scale, including for changing text widths.
export function travel(from:Box, to:Box, progress:number, localWidth:number, localHeight:number) {
  if (Math.min(from.width,from.height,to.width,to.height,localWidth,localHeight)<=0) return null
  const remaining=1-progress
  return {
    x:(from.left-to.left+(from.width-to.width)/2)*localWidth/to.width*remaining,
    y:(from.top-to.top+(from.height-to.height)/2)*localHeight/to.height*remaining,
    scale:1+(Math.min(from.width/to.width,from.height/to.height)-1)*remaining
  }
}

// Keep a number and its unit on the same line without changing the value.
export function keepUnits(text:string) {
  return text.replace(/(\d) (?=₽|кг|г(?:\s|$)|%)/g, (_,digit) => digit + "\u00a0")
}

// A lead is a whole row. Paired values always share priority. Plans without
// this field retain their original sizes, alignment and reveal positions.
export function rowPriority(lead:number | undefined, index:number) {
  if (lead === undefined) return "default"
  if (lead === 0) return "peer"
  return lead === index + 1 ? "primary" : "support"
}

// Center the visible group until its neighbours arrive. Reserve the full
// row vertically, and ease into the final grid just before each reveal.
// Only run on ordered reveals, never shift an existing bar's zero axis.
export function revealOffset(row:SceneItem[], seconds:number) {
  if (row.length < 2 || row.some((item,i) => item.kind === "bar" ||
      (i > 0 && (item.at ?? 0) < (row[i-1].at ?? 0)))) return 0
  let offset = 0
  for (const item of row.slice(1)) {
    const at = item.at ?? 0
    if (at > 0) offset += 0.5 * (1-ramp(seconds,Math.max(0,at-0.34),at+0.12))
  }
  return offset
}
