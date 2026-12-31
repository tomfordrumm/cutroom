import { useEffect, useMemo, useState } from "react"
import { AbsoluteFill, Audio, continueRender, delayRender, Sequence, useCurrentFrame } from "remotion"
import { BaseVideo } from "./components/BaseVideo"
import { AudioTracks } from "./components/AudioTracks"
import { workflowTrails, type Trail } from "./components/workflowMotion"
import { ClickCue, WordShift, FocusSlot, DualGauge, OrbitCards, MatteDepth, type DepthProps } from "./library"
import { BUILTIN } from "./components/builtin"
import { captionWindow, visibleWords } from "./captionWindow"
import { Captions } from "./components/Captions"
import { PiecesVideo } from "./components/Pieces"
import { ThemeContext } from "./kit"
import { LayoutContext, OverlayContext, safeArea, type Layout, type Zoom } from "./layout"
import { zoomScale } from "./zoom"
import { useLayoutCheck } from "./checkLayout"
import { PACK, PACK_CAPTIONS, PACK_COMPONENTS } from "./pack"
import { DEFAULT_THEME, type Box, type CaptionsSettings, type Framing, type MainProps, type OverlayProps, type PlacedOverlay } from "./types"

// Agent-written components: custom/<Name>.tsx with a default export.
declare const require: { context: (dir: string, deep: boolean, pattern: RegExp) => { keys: () => string[]; (key: string): { default: React.ComponentType<OverlayProps> } } }
const customContext = require.context("./custom", false, /\.tsx$/)
const CUSTOM: Record<string, React.ComponentType<OverlayProps>> = {
  ClickCue, WordShift, FocusSlot, DualGauge, OrbitCards,
  ...Object.fromEntries(
    customContext.keys().map((key) => [key.replace(/^\.\//, "").replace(/\.tsx$/, ""), customContext(key).default]),
  ),
}

export const defaultProps: MainProps = {
  videoUrl: null,
  video: null,
  audioUrl: null,
  width: 1080,
  height: 1920,
  fps: 30,
  durationInFrames: 300,
  theme: DEFAULT_THEME,
  captions: null,
  words: [],
  overlays: [],
  faces: [],
  framing: [],
  audio: [],
  musicDuck: null,
  isolate: null,
}

/** Punch-in zoom on the video: eases to `scale` around (x, y) and back. */
function zoomAt(frame: number, zooms: PlacedOverlay[]): Zoom {
  const zoom = zooms.find((z) => frame >= z.from && frame < z.to)
  if (!zoom) return { scale: 1, originX: 0.5, originY: 0.5 }
  const scale = zoomScale(frame, zoom.from, zoom.to, zoom.props)
  const x = typeof zoom.props.x === "number" ? zoom.props.x : 0.5
  const y = typeof zoom.props.y === "number" ? zoom.props.y : 0.4
  return { scale, originX: x, originY: y }
}

const WIDE: Zoom = { scale: 1, originX: 0.5, originY: 0.5 }

/**
 * One scale-around-a-point for `outer` over `inner`: a zoom on a punched-in
 * shot as the eye sees it. Same as src/cut-kinds.js composeScale.
 */
function composeZoom(outer: Zoom, inner: Zoom): Zoom {
  const scale = outer.scale * inner.scale
  if (Math.abs(scale - 1) < 1e-9) return { scale: 1, originX: 0.5, originY: 0.5 }
  const at = (o: number, i: number) => (outer.scale * (1 - inner.scale) * i + (1 - outer.scale) * o) / (1 - scale)
  return { scale, originX: at(outer.originX, inner.originX), originY: at(outer.originY, inner.originY) }
}

/** The framing of a punched-in piece at a frame: a hard change at the join, no easing. */
function framingAt(frame: number, framing: Framing[]): Zoom {
  const f = framing.find((p) => frame >= p.from && frame < p.to)
  return f ? { scale: f.scale, originX: f.x, originY: f.y } : WIDE
}

/** Area the captions occupy: two lines centred on the chosen line. */
function captionsBox(settings: CaptionsSettings, p: MainProps, u: number): Box {
  const safe = safeArea(p.width, p.height)
  const h = 170 * u
  const bottomCentre = p.height - safe.bottom - h / 2
  let centre = bottomCentre
  if (settings.position === "center") centre = p.height * 0.5
  if (settings.position === "auto") {
    const bottoms = p.faces.flatMap((f) => (f.box ? [(f.box[1] + f.box[3]) * p.height] : [])).sort((a, b) => a - b)
    const faceBottom = bottoms.length ? bottoms[Math.floor(bottoms.length * 0.9)] : null
    centre = faceBottom === null ? bottomCentre : Math.min(bottomCentre, Math.max(p.height * 0.45, faceBottom + 40 * u + h / 2))
  }
  return { x: safe.left, y: centre - h / 2, w: p.width - safe.left - safe.right, h }
}

function OverlayView({ overlay, trail, ...rest }: { overlay: PlacedOverlay; trail?: Trail } & Omit<OverlayProps, "props">) {
  if (overlay.type === "video" && overlay.props.matte && (overlay.props.depth === "flyby" || overlay.props.depth === "headline"))
    return <MatteDepth {...overlay.props as DepthProps} />
  const replaced = PACK.replaces[overlay.type]
  const Component = overlay.type === "custom"
    ? CUSTOM[overlay.component ?? ""]
    : overlay.type === "pack"
      ? PACK_COMPONENTS[overlay.component ?? ""]
      : (replaced && PACK_COMPONENTS[replaced]) || BUILTIN[overlay.type]
  if (!Component) throw new Error(`Unknown overlay ${overlay.type}${overlay.component ? `/${overlay.component}` : ""}`)
  return <Component props={trail ? { ...overlay.props, trail } : overlay.props} {...rest} />
}

/** Same rule as the worker (graphics.js isFullFrame). */
function isFullFrame(o: PlacedOverlay) {
  const full = PACK.fullFrame ?? []
  return o.type === "workflow" || o.type === "fullscreen" || o.props.fullFrame === true
    || ((o.type === "image" || o.type === "video") && (o.props.position ?? "full") === "full")
    || (o.type === "pack" && full.includes(o.component ?? ""))
    || (Boolean(PACK.replaces[o.type]) && full.includes(PACK.replaces[o.type]))
}

function useFonts(families: string[]) {
  const [handle] = useState(() => delayRender("fonts"))
  useEffect(() => {
    // A variable font declares a range ("400 900"): load both ends.
    const specs = PACK.fonts.flatMap((f) => String(f.weight).split(" ").map((w) => `${f.style === "italic" ? "italic " : ""}${w} 64px "${f.family}"`))
    const loads = [
      ...specs,
      ...families.map((family) => `800 64px "${family}"`),
    ].map((spec) => document.fonts.load(spec, "Аа Bb 0").catch(() => []))
    Promise.all(loads).then(() => document.fonts.ready).then(() => continueRender(handle))
  }, [handle]) // eslint-disable-line react-hooks/exhaustive-deps
}

export function Main(p: MainProps) {
  const frame = useCurrentFrame()
  const theme = { ...DEFAULT_THEME, ...PACK.theme, ...p.theme }
  useFonts([...new Set([theme.font, theme.displayFont, theme.captionFont])])

  const u = Math.min(p.width, p.height) / 1080
  const zooms = useMemo(() => p.overlays.filter((o) => o.type === "zoom"), [p.overlays])
  const framing = useMemo(() => p.framing ?? [], [p.framing])
  const layers = p.overlays.filter((o) => o.type !== "zoom")
  const trails = useMemo(() => workflowTrails(p.overlays), [p.overlays])
  const captions = p.captions && p.captions.style !== "off" ? p.captions : null
  const captionArea = useMemo(() => (captions ? captionsBox(captions, p, u) : null), [captions, p, u])
  const layout: Layout = useMemo(() => ({
    width: p.width, height: p.height, fps: p.fps, u,
    safe: safeArea(p.width, p.height),
    captions: captionArea,
    faces: p.faces ?? [],
    zoomAt: (f: number) => composeZoom(zoomAt(f, zooms), framingAt(f, framing)),
  }), [p.width, p.height, p.fps, u, captionArea, p.faces, zooms, framing])
  // Pieces scale themselves (a transition then blends two framings); the joined video is scaled here.
  const shot = p.video ? WIDE : framingAt(frame, framing)
  const { scale, originX, originY } = zoomAt(frame, zooms)
  const { hidden: captionsHidden, from, to } = captionWindow(layers, frame)
  const captionWords = useMemo(() => visibleWords(p.words, from, to, p.fps), [p.words, from, to, p.fps])
  // Captions over a light card switch style; over a full-frame clip or photo they stay as over video unless props.backdrop says otherwise.
  const backdrop = layers.some((o) => isFullFrame(o) && frame >= o.from && frame < o.to
    && (o.props.backdrop === "graphic" || (o.props.backdrop !== "video" && !(o.type === "workflow" && o.props.workflowStyle === "tech") && o.type !== "image" && o.type !== "video"))) ? "graphic" : "video"
  const isolate = p.isolate ?? null
  useLayoutCheck(isolate?.layer === "overlay" ? isolate.id : null, frame, u, p.shot ?? 0)
  const shown = isolate ? (isolate.layer === "overlay" ? layers.filter((o) => o.id === isolate.id) : []) : layers
  const CaptionsComponent = PACK_CAPTIONS ?? Captions

  return (
    <LayoutContext.Provider value={layout}>
      <ThemeContext.Provider value={theme}>
      <AbsoluteFill data-cutroom-root="" style={{ background: isolate ? "transparent" : "#000", fontFamily: `"${theme.font}", system-ui, sans-serif` }}>
        {!isolate && (
          <AbsoluteFill style={{ transform: `scale(${scale})`, transformOrigin: `${originX * 100}% ${originY * 100}%` }}>
            {p.video
              ? <PiecesVideo video={p.video} framing={framing} />
              : p.videoUrl && (
                <AbsoluteFill style={{ transform: `scale(${shot.scale})`, transformOrigin: `${shot.originX * 100}% ${shot.originY * 100}%` }}>
                  <BaseVideo src={p.videoUrl} style={{ width: "100%", height: "100%", objectFit: "cover" }} />
                </AbsoluteFill>
              )}
          </AbsoluteFill>
        )}
        {shown.map((overlay) => (
          <Sequence key={overlay.id} from={overlay.from} durationInFrames={Math.max(1, overlay.to - overlay.from)} layout="none">
            <OverlayContext.Provider value={{ id: overlay.id, from: overlay.from, to: overlay.to, programFrames: p.durationInFrames }}>
              <AbsoluteFill>
                <OverlayView overlay={overlay} trail={trails.get(overlay.id)} theme={theme} u={u} width={p.width} height={p.height} />
              </AbsoluteFill>
            </OverlayContext.Provider>
          </Sequence>
        ))}
        {!isolate && p.video && p.audioUrl ? <Audio src={p.audioUrl} /> : null}
        {!isolate && p.audio?.length ? <AudioTracks tracks={p.audio} words={p.words} fps={p.fps} duck={p.musicDuck ?? null} /> : null}
        {captions && captionArea && (!isolate || isolate.layer === "captions") && (
          <CaptionsComponent words={captionWords} settings={captions} theme={theme} u={u} width={p.width} height={p.height} hidden={captionsHidden} box={captionArea} backdrop={backdrop} />
        )}
      </AbsoluteFill>
      </ThemeContext.Provider>
    </LayoutContext.Provider>
  )
}
