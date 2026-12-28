import type { PlacedOverlay } from "../types"

export type WorkflowStyle = "realistic" | "editorial" | "tech"

export type SceneItem = {
  kind?: "text" | "hero" | "note" | "ask" | "answer" | "bar"
  text: string
  label?: string
  picture?: "bag" | "box" | "bottle" | "sheet" | `pack:${string}`
  scale?: number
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
  title: string
  items?: string[]
  body?: string
  text?: string
  button?: string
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
