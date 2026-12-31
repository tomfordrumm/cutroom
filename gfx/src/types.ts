// Input of the Cutroom composition. The worker builds it from graphics.json
// (times in source seconds) and the version's timeline (program time).
import type { MusicDuck } from "./duck"
import type { ShaderKind } from "./library/shader-cuts"
import type { Direction, TransitionKind } from "./library/transitions"

export type Theme = {
  /** Highlights: active caption word, kicker, bullets, numbers. */
  accent: string
  /** Text drawn on the accent colour. */
  accentForeground: string
  /** A rare partner of the accent: a second state, the "after" of a comparison. */
  accent2: string
  /** Full-screen graphics background. */
  background: string
  /** A second ground: the far plane, a well under cards. */
  deep: string
  /** Text on the background. */
  foreground: string
  /** Secondary text and labels on the background. */
  mute: string
  /** Hairlines, card edges, dividers. */
  line: string
  /** Cards over the video (titles, lists). */
  card: string
  cardForeground: string
  /** Corner radius at 1080 px width. */
  radius: number
  /** Font families; a taste pack bundles its own fonts. */
  font: string
  displayFont: string
  captionFont: string
}

export const DEFAULT_THEME: Theme = {
  accent: "#22c55e",
  accentForeground: "#0a0a0a",
  accent2: "#60a5fa",
  background: "#0a0a0a",
  deep: "#050505",
  foreground: "#fafafa",
  mute: "#a1a1aa",
  line: "#27272a",
  card: "#ffffff",
  cardForeground: "#0a0a0a",
  radius: 28,
  font: "Inter Variable",
  displayFont: "Inter Variable",
  captionFont: "Inter Variable",
}

export type CaptionsSettings = {
  style: "pill" | "plain" | "off"
  /** bottom: above the platform's bottom safe zone; auto: just under the face; center. */
  position: "bottom" | "center" | "auto"
  /** Derived for plain captions on camera footage with a reference palette. */
  videoAccent?: string
  wordsPerPage: number
  uppercase: boolean
}

export type Word = { start: number; end: number; text: string }

export type PlacedOverlay = {
  id: string
  type: string
  /** For type "custom": file name in custom/ without .tsx. */
  component?: string
  /** Program frames. */
  from: number
  to: number
  props: Record<string, unknown>
}

/** Presenter's face at program second t: [x, y, w, h] as 0–1 of the frame, null when not found. */
export type FaceSample = { t: number; box: [number, number, number, number] | null; count?: number }

/** Review renders: draw only one layer on a transparent frame, to measure it. */
export type Isolate = { layer: "overlay"; id: string } | { layer: "captions" }

/** Music bed or sound effect on program frames. Volumes are linear, 0–1. */
export type AudioTrack = {
  id: string
  type: "music" | "sfx"
  src: string
  from: number
  to: number
  volume: number
  /** Music only: level between phrases (the bed rises when nobody speaks). */
  pauseVolume?: number
  fadeIn?: number
  fadeOut?: number
  /** Seconds into the file where playback starts. */
  offset?: number
  loop?: boolean
}

/**
 * The author's video as separate pieces with handles (core renderPieces):
 * each piece shows program frames [from, to); `offset` turns a composition
 * frame into the piece's own frame (frame + offset, before rounding).
 */
export type VideoPiece = { url: string; from: number; to: number; offset: number }

/** A transition across the join of pieces `a` and `a + 1`, over composition frames [start, end). */
export type PieceTransition = {
  a: number
  start: number
  end: number
  kind: TransitionKind | ShaderKind
  direction?: Direction
  blur?: number
  seed?: number | string
  x?: number
  y?: number
}

export type PiecesVideo = { pieces: VideoPiece[]; transitions: PieceTransition[] }

/** A piece shown closer after a punch cut: composition frames [from, to), scale around (x, y) of the frame. */
export type Framing = { piece: number; from: number; to: number; scale: number; x: number; y: number }

export type MainProps = {
  videoUrl: string | null
  /** Pieces instead of the joined video; the sound then comes from `audioUrl`. */
  video?: PiecesVideo | null
  audioUrl?: string | null
  width: number
  height: number
  fps: number
  durationInFrames: number
  theme: Theme
  captions: CaptionsSettings | null
  words: Word[]
  overlays: PlacedOverlay[]
  faces: FaceSample[]
  /** Close pieces after punch cuts; none in versions without them. */
  framing?: Framing[]
  audio?: AudioTrack[]
  /** How the music ducks under speech; null keeps the shape of versions made before it (gfx/src/duck.ts). */
  musicDuck?: MusicDuck | null
  isolate?: Isolate | null
  /** Which of the "Shots" this is: names the still in the layout check's log. */
  shot?: number
}

/** One still of the "Shots" composition: a program frame, whole or one layer of it. */
export type Shot = { frame: number; isolate?: Isolate | null }

/** Pixel rectangle in composition coordinates. */
export type Box = { x: number; y: number; w: number; h: number }

/** What every overlay component receives. `u` is one pixel at 1080 px of the short side. */
export type OverlayProps<P = Record<string, unknown>> = {
  props: P
  theme: Theme
  u: number
  width: number
  height: number
}

/** One continuous silent VP9 layer from cutroom matte, in source seconds.
 * top is the highest foreground row as a fraction of the source height. */
export type PresenterMatte = {
  start: number
  end: number
  fps: number
  frames: number
  top?: number
  usable?: boolean
}

export type DepthProps = {
  src: string
  matte: PresenterMatte
  text: string
  /** Seconds from the layer start to the fully legible hold. */
  at?: number
} & (
  | { depth: "headline" }
  | { depth: "flyby"; icon?: "mail" | "job" | "check" | "search"; direction?: "left" | "right" }
)
