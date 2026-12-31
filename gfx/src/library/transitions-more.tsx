// More cuts for `Transition`: each draws the whole cut from both scenes and the
// progress `p` 0–1. They work on any content, the author's video included, and
// need nothing but CSS and SVG. Adapted from remocn (lens-zoom, glitch-cut,
// pixel-sort, venetian-blinds, iris-wipe, hyperspace; MIT, LICENSE-remocn.md)
// and RemotionUI (chromatic-aberration-wipe, liquid-warp, grid-pixelate-wipe;
// MIT, LICENSE-remotion-ui.md); wipe, clockWipe, cardFlip and flash are ours.
import React, { useId, useMemo, type CSSProperties, type ReactNode } from "react"
import { AbsoluteFill, Easing, interpolate, random } from "remotion"
import { CLAMP } from "./common"
import { TapReveal, TrackCut } from "./action-cuts"

export type CutOptions = {
  direction: "left" | "right" | "up" | "down"
  /** Point of interest, 0–1 of the frame: where an iris closes or a lens punches in. */
  x: number
  y: number
  seed: number | string
  /** Blur in px at 1080. */
  blur: number
  u: number
  width: number
  height: number
  accent: string
  background: string
}

export type CutProps = { p: number; from: ReactNode; to: ReactNode; o: CutOptions }

const fill: CSSProperties = { position: "absolute", inset: 0 }
const clamp01 = (v: number) => Math.min(1, Math.max(0, v))
const hump = (p: number) => Math.sin(Math.PI * clamp01(p))

/** Red, green and blue of a scene as three screened copies, `offset` px apart along `axis`. */
function ChannelSplit({ children, offset, axis = "x", scale = [1, 1, 1], origin = "50% 50%" }: { children: ReactNode; offset: number; axis?: "x" | "y"; scale?: [number, number, number]; origin?: string }) {
  const id = useId().replace(/:/g, "")
  const channels = [
    { key: "r", matrix: "1 0 0 0 0  0 0 0 0 0  0 0 0 0 0  0 0 0 1 0", shift: 1, k: scale[0] },
    { key: "g", matrix: "0 0 0 0 0  0 1 0 0 0  0 0 0 0 0  0 0 0 1 0", shift: 0, k: scale[1] },
    { key: "b", matrix: "0 0 0 0 0  0 0 0 0 0  0 0 1 0 0  0 0 0 1 0", shift: -1, k: scale[2] },
  ]
  if (Math.abs(offset) < 0.1 && scale.every((k) => k === 1)) return <div style={fill}>{children}</div>
  return (
    <div style={{ ...fill, background: "#000", isolation: "isolate" }}>
      <svg width={0} height={0} style={{ position: "absolute" }} aria-hidden>
        <defs>
          {channels.map((c) => (
            <filter key={c.key} id={`${id}-${c.key}`} colorInterpolationFilters="sRGB"><feColorMatrix type="matrix" values={c.matrix} /></filter>
          ))}
        </defs>
      </svg>
      {channels.map((c) => (
        <div key={c.key} style={{ ...fill, mixBlendMode: "screen", filter: `url(#${id}-${c.key})`, translate: axis === "x" ? `${c.shift * offset}px 0px` : `0px ${c.shift * offset}px`, scale: `${c.k}`, transformOrigin: origin }}>
          {children}
        </div>
      ))}
    </div>
  )
}

// ---------- lens zoom (remocn) ---------------------------------------------------

function lensMagnification(r: number, fov: number) {
  if (fov < 0.01) return 1
  const theta = (Math.min(fov, 178) / 2) * (Math.PI / 180)
  const peak = Math.tan(theta) / theta
  if (r <= 0) return peak
  const a = r * theta
  if (a >= Math.PI / 2 - 1e-3) return 1
  const rSource = Math.tan(a) / Math.tan(theta)
  return rSource <= 1e-6 ? peak : Math.max(1, r / rSource)
}

function radiusFor(target: number, fov: number) {
  let lo = 0, hi = 1
  for (let i = 0; i < 20; i++) {
    const mid = (lo + hi) / 2
    if (lensMagnification(mid, fov) > target) lo = mid
    else hi = mid
  }
  return (lo + hi) / 2
}

function ringPath(inner: number, outer: number | null, w: number, h: number, cx: number, cy: number) {
  const circle = (r: number, cw: boolean) => `M ${cx + r} ${cy} A ${r} ${r} 0 1 ${cw ? 1 : 0} ${cx - r} ${cy} A ${r} ${r} 0 1 ${cw ? 1 : 0} ${cx + r} ${cy} Z`
  const out = outer === null ? `M 0 0 L ${w} 0 L ${w} ${h} L 0 ${h} Z` : circle(outer, true)
  return inner > 0 ? `${out} ${circle(inner, false)}` : out
}

function hashed(seed: number, i: number) {
  let t = Math.imul(i ^ seed, 0x27d4eb2d)
  t ^= t >>> 15
  t = Math.imul(t, 0x85ebca6b)
  t ^= t >>> 13
  return ((t >>> 0) / 4294967296) * 2 - 1
}

function noise(seed: number, t: number) {
  const i = Math.floor(t), f = t - i, s = f * f * (3 - 2 * f)
  return hashed(seed, i) * (1 - s) + hashed(seed, i + 1) * s
}

/** One side of the punch: barrel distortion as nested magnified rings, zoom blur as scaled copies. */
function Lens({ scene, scale, fov, blur, rotation, cx, cy, width, height }: { scene: ReactNode; scale: number; fov: number; blur: number; rotation: number; cx: number; cy: number; width: number; height: number }) {
  const peak = lensMagnification(0, fov)
  const steps = peak <= 1.001 ? 0 : 4
  const rings = Array.from({ length: steps }, (_, i) => {
    const s = 1 + ((peak - 1) * (i + 0.5)) / steps
    return { s, r: radiusFor(s, fov) }
  })
  const samples = blur <= 0.05 ? 1 : Math.max(2, Math.round((3 * blur) / 60))
  const weights = Array.from({ length: samples }, (_, j) => (1 - j / samples) ** 1.5)
  const groups: { key: number; alpha: number; copies: { key: string; clip: string; k: number }[] }[] = []
  let running = 0
  for (let j = samples - 1; j >= 0; j--) {
    running += weights[j]
    const g = samples === 1 ? 1 : 1 + (blur / 100) * (j / (samples - 1))
    const half = (width / 2) * g
    const copies = [{ key: "base", clip: ringPath(rings.length ? rings[0].r * half : 0, null, width, height, cx, cy), k: g * scale }]
    rings.forEach((ring, i) => copies.push({ key: `${i}`, clip: ringPath(i + 1 < rings.length ? rings[i + 1].r * half : 0, ring.r * half, width, height, cx, cy), k: g * ring.s * scale }))
    groups.push({ key: j, alpha: weights[j] / running, copies })
  }
  return (
    <div style={fill}>
      {groups.map(({ key, alpha, copies }) => (
        <div key={key} style={{ ...fill, opacity: alpha }}>
          {copies.map((c) => (
            <div key={c.key} style={{ ...fill, clipPath: `path("${c.clip}")`, rotate: `${rotation}deg`, scale: `${c.k}`, transformOrigin: `${cx}px ${cy}px` }}>{scene}</div>
          ))}
        </div>
      ))}
    </div>
  )
}

/** A hard cut hidden in a lens punch-in: barrel distortion, zoom blur, colour split and shake. */
export function LensZoom({ p, from, to, o }: CutProps) {
  const { width, height } = o
  const cx = o.x * width, cy = o.y * height
  const leaving = p < 0.5
  const q = leaving
    ? interpolate(p, [0, 0.5], [0, 1], { ...CLAMP, easing: Easing.bezier(0.54, 0, 0.82, 0.8) })
    : interpolate(p, [0.5, 1], [0, 1], { ...CLAMP, easing: Easing.bezier(0.18, 0.2, 0.46, 1) })
  const lerp = (a: number, b: number) => a + (b - a) * q
  const shakeEnvelope = interpolate(p, [0.5 - 9 / 22, 0.5 - 3 / 22, 0.5 + 4 / 22, 0.5 + 8 / 22], [0, 0.5, 0.5, 0], CLAMP)
  const t = p * 9
  const octave = (seed: number) => noise(seed, t) + 0.45 * noise(seed + 977, t * 2.6)
  const shift = 73 * o.u * shakeEnvelope
  const split = 0.01 * hump(p)
  return (
    <AbsoluteFill style={{ background: "#000", overflow: "hidden" }}>
      <div style={{ ...fill, translate: `${octave(11) * shift}px ${octave(23) * shift}px`, rotate: `${octave(41) * 1.1 * shakeEnvelope}deg`, transformOrigin: `${cx}px ${cy}px` }}>
        <ChannelSplit offset={0} scale={[1 + split, 1, 1 - split]} origin={`${cx}px ${cy}px`}>
          <Lens
            scene={leaving ? from : to}
            scale={leaving ? lerp(1, 1.5) : lerp(1.35, 1)}
            fov={leaving ? lerp(0, 160) : lerp(135, 0)}
            blur={(leaving ? lerp(0, 60) : lerp(45, 0)) * o.blur / 16}
            rotation={leaving ? lerp(0, -12) : lerp(-12, 0) * (1 - q)}
            cx={cx} cy={cy} width={width} height={height}
          />
        </ChannelSplit>
      </div>
    </AbsoluteFill>
  )
}

// ---------- glitch (remocn glitch-cut, CSS) --------------------------------------

/** A hard cut torn into displaced bands with a colour split and corrupted blocks. */
export function Glitch({ p, from, to, o }: CutProps) {
  const { width, height, u, seed } = o
  const energy = hump(p) ** 0.7
  if (energy < 0.002) return <AbsoluteFill>{p < 0.5 ? from : to}</AbsoluteFill>
  const clock = Math.floor(p * 22)
  const bands = 9
  const h = 100 / bands
  const blocks = Array.from({ length: 5 }, (_, i) => {
    const r = (k: string) => random(`glitch-${seed}-${clock}-${k}-${i}`)
    return { show: r("on") < energy * 0.9, x: r("x") * 80, y: r("y") * 90, w: 10 + r("w") * 30, hh: 2 + r("h") * 6, dx: (r("dx") - 0.5) * 160 * u, other: r("o") < 0.5 }
  })
  return (
    <AbsoluteFill style={{ background: "#000", overflow: "hidden" }}>
      {Array.from({ length: bands }, (_, band) => {
        const cut = 0.5 + (random(`glitch-${seed}-cut-${band}`) - 0.5) * 0.32
        const torn = random(`glitch-${seed}-torn-${clock}-${band}`) > 0.4
        const amount = random(`glitch-${seed}-shift-${clock}-${band}`) - 0.5
        const dx = torn ? amount * 0.3 * width * energy : 0
        return (
          <div key={band} style={{ ...fill, clipPath: `inset(${band * h}% 0 ${100 - (band + 1) * h}% 0)`, translate: `${dx}px 0px` }}>
            <ChannelSplit offset={torn ? 18 * u * energy * (0.35 + Math.abs(amount)) : 0}>{p >= cut ? to : from}</ChannelSplit>
          </div>
        )
      })}
      {blocks.map((b, i) => (b.show ? (
        <div key={i} style={{ ...fill, clipPath: `inset(${b.y}% ${100 - b.x - b.w}% ${100 - b.y - b.hh}% ${b.x}%)`, translate: `${b.dx}px 0px` }}>
          {(p >= 0.5) !== b.other ? to : from}
        </div>
      ) : null))}
      <AbsoluteFill style={{ background: "rgb(120, 40, 255)", mixBlendMode: "screen", opacity: 0.12 * energy * random(`glitch-${seed}-tint-${clock}`) }} />
      <AbsoluteFill style={{ opacity: 0.25 * energy, background: `repeating-linear-gradient(0deg, rgba(0,0,0,0.6) 0px, rgba(0,0,0,0.6) ${2 * u}px, transparent ${2 * u}px, transparent ${5 * u}px)` }} />
    </AbsoluteFill>
  )
}

// ---------- chroma slide (RemotionUI chromatic-aberration-wipe) ---------------------

/** Both scenes slide past with their colour channels pulled apart at speed. */
export function ChromaSlide({ p, from, to, o }: CutProps) {
  const e = Easing.inOut(Easing.cubic)(clamp01(p))
  const horizontal = o.direction === "left" || o.direction === "right"
  const sign = o.direction === "left" || o.direction === "up" ? -1 : 1
  const separation = 34 * o.u * hump(p)
  const smear = hump(p) * o.blur * 0.6 * o.u
  const at = (offset: number): CSSProperties => ({ ...fill, translate: horizontal ? `${offset}% 0%` : `0% ${offset}%`, filter: smear > 0.3 ? `blur(${smear}px)` : undefined })
  return (
    <AbsoluteFill style={{ background: "#000", overflow: "hidden" }}>
      <div style={at(e * 100 * sign)}><ChannelSplit offset={separation} axis={horizontal ? "x" : "y"}>{from}</ChannelSplit></div>
      <div style={at((e - 1) * 100 * sign)}><ChannelSplit offset={separation} axis={horizontal ? "x" : "y"}>{to}</ChannelSplit></div>
    </AbsoluteFill>
  )
}

// ---------- liquid (RemotionUI liquid-warp) ----------------------------------------

/** The picture melts into a churning liquid and resolves as the next scene. */
export function Liquid({ p, from, to, o }: CutProps) {
  const id = useId().replace(/:/g, "")
  const unit = Math.min(o.width, o.height)
  const k = 4 * clamp01(p) * (1 - clamp01(p))
  const scale = 0.12 * unit * k
  const blur = 3 * o.u * k
  const seedBase = typeof o.seed === "number" ? o.seed : Math.round(random(`liquid-${o.seed}`) * 100)
  const seed = Math.round(seedBase + clamp01(p) * 6)
  const drag = scale / 2 + blur * 3
  const overscan = drag > 0 ? Math.min(3, unit / Math.max(1, unit - 2 * (drag + 2))) : 1
  const mixT = interpolate(p, [0.3, 0.7], [0, 1], { ...CLAMP, easing: Easing.inOut(Easing.quad) })
  return (
    <AbsoluteFill style={{ background: o.background, overflow: "hidden" }}>
      <svg width={0} height={0} style={{ position: "absolute" }} aria-hidden>
        <filter id={id} x="-10%" y="-10%" width="120%" height="120%" colorInterpolationFilters="sRGB">
          <feTurbulence type="fractalNoise" baseFrequency={0.006 / o.u} numOctaves={2} seed={seed} result="noise" />
          <feDisplacementMap in="SourceGraphic" in2="noise" scale={scale} xChannelSelector="R" yChannelSelector="G" result="moved" />
          <feGaussianBlur in="moved" stdDeviation={blur} />
        </filter>
      </svg>
      <div style={{ ...fill, filter: scale > 0.5 ? `url(#${id})` : undefined, scale: `${overscan}` }}>
        <div style={fill}>{from}</div>
        <div style={{ ...fill, opacity: mixT }}>{to}</div>
      </div>
    </AbsoluteFill>
  )
}

// ---------- pixel sort (remocn) --------------------------------------------------------

/** The scene melts into glowing vertical streaks and the next drops in column by column. */
export function PixelSort({ p, from, to, o }: CutProps) {
  const { width, height, seed } = o
  const count = Math.max(8, Math.round(36 * width / Math.max(width, height) * (height > width ? 1.4 : 1)))
  const columns = useMemo(() => Array.from({ length: count }, (_, i) => {
    const r = (k: string) => random(`pixel-sort-${seed}-${k}-${i}`)
    const left = Math.floor((i * width) / count)
    return {
      left,
      w: Math.floor(((i + 1) * width) / count) - left + (i < count - 1 ? 1 : 0),
      meltAt: r("m") * 0.2, amount: 0.25 + r("a") ** 2 * 1.6, glow: 0.15 + r("g") * 0.75,
      streakFrom: 10 + r("s") * 50, snapAt: 0.5 + r("t") * 0.24 + 0.14,
    }
  }), [count, seed, width])
  const column = (c: (typeof columns)[number], scene: ReactNode, transform: string, origin: string, streak: number, opacity = 1) => (
    <div key={c.left} style={{ position: "absolute", left: c.left, top: 0, width: c.w, height, overflow: "hidden", opacity }}>
      <div style={{ position: "absolute", left: -c.left, top: 0, width, height, transformOrigin: origin, transform }}>{scene}</div>
      {streak > 0.002 && <div style={{ ...fill, opacity: streak, background: `linear-gradient(to bottom, transparent ${c.streakFrom}%, #FFFFFF ${c.streakFrom + 30}%, transparent 100%)` }} />}
    </div>
  )
  return (
    <AbsoluteFill style={{ background: "#000", overflow: "hidden" }}>
      {columns.map((c) => {
        const m = Easing.in(Easing.cubic)(interpolate(p, [c.meltAt, c.meltAt + 0.42], [0, 1], CLAMP))
        return column(c, from, `scaleY(${1 + m * c.amount * 4})`, `50% ${c.streakFrom}%`, m * c.glow)
      })}
      {columns.map((c) => {
        const drop = interpolate(p, [c.snapAt - 0.14, c.snapAt], [0, 1], CLAMP)
        if (drop <= 0) return null
        const snap = Easing.out(Easing.back(1.6))(interpolate(p, [c.snapAt, c.snapAt + 0.12], [0, 1], CLAMP))
        const stretch = interpolate(snap, [0, 1], [1 + c.amount * 3, 1])
        const shift = -(1 - Easing.out(Easing.cubic)(drop)) * height * 1.1
        return column(c, to, `translateY(${shift}px) scaleY(${stretch})`, "50% 0%", (1 - clamp01(snap)) * Math.max(0.5, c.glow), interpolate(drop, [0, 0.3], [0, 1], CLAMP))
      })}
    </AbsoluteFill>
  )
}

// ---------- blinds (remocn venetian-blinds) ----------------------------------------------

/** Horizontal slats of the old scene turn edge-on in a staggered ripple over the new one. */
export function Blinds({ p, from, to, o }: CutProps) {
  const { width, height } = o
  const count = height > width ? 8 : 6
  const spread = 0.5
  const order = (i: number) => {
    const t = count <= 1 ? 0 : i / (count - 1)
    return o.direction === "up" ? 1 - t : o.direction === "left" || o.direction === "right" ? Math.abs(t - 0.5) * 2 : t
  }
  const settle = interpolate(p, [0, 1], [1.06, 1], { ...CLAMP, easing: Easing.out(Easing.cubic) })
  return (
    <AbsoluteFill style={{ background: "#000", overflow: "hidden" }}>
      <div style={{ ...fill, transform: `scale(${settle})` }}>{to}</div>
      <div style={{ ...fill, perspective: height * 2.2 }}>
        {Array.from({ length: count }, (_, i) => {
          const top = Math.floor((i * height) / count)
          const bottom = Math.floor(((i + 1) * height) / count)
          const start = order(i) * spread
          const angle = Easing.bezier(0.55, 0, 0.35, 1)(interpolate(p, [start, start + 1 - spread], [0, 1], CLAMP)) * 90
          const fade = interpolate(angle, [76, 88], [1, 0], CLAMP)
          if (fade <= 0) return null
          return (
            <div key={i} style={{ position: "absolute", left: 0, top, width, height: bottom - top + (i < count - 1 ? 1 : 0), overflow: "hidden", transform: `rotateX(${angle}deg)`, backfaceVisibility: "hidden", opacity: fade }}>
              <div style={{ position: "absolute", left: 0, top: -top, width, height }}>{from}</div>
              <div style={{ ...fill, background: "#000", opacity: Math.sin((angle * Math.PI) / 180) * 0.85 }} />
              <div style={{ position: "absolute", left: 0, right: 0, top: 0, height: 3 * o.u, background: `color-mix(in srgb, ${o.accent} 60%, #fff)`, opacity: Math.sin((angle * Math.PI) / 180) }} />
            </div>
          )
        })}
      </div>
    </AbsoluteFill>
  )
}

// ---------- pixelate (RemotionUI grid-pixelate-wipe) --------------------------------------

/** The next scene appears cell by cell: squares sweeping in, or dots growing from the centre. */
export function Pixelate({ p, from, to, o, dots = false }: CutProps & { dots?: boolean }) {
  const { width, height } = o
  const cell = Math.min(width, height) / (dots ? 8 : 9)
  const cols = Math.round(width / cell), rows = Math.round(height / cell)
  const stagger = 0.8
  const rank = (col: number, row: number) => {
    const uu = cols <= 1 ? 0 : col / (cols - 1), vv = rows <= 1 ? 0 : row / (rows - 1)
    if (dots) return Math.min(1, Math.hypot(uu - o.x, vv - o.y) / 0.9)
    // Squares sweep in the direction with a scatter, so they read as pixels, not as a bar.
    const sweep = o.direction === "left" ? 1 - uu : o.direction === "right" ? uu : o.direction === "up" ? 1 - vv : vv
    return clamp01(sweep * 0.7 + random(`pixelate-${o.seed}-${col}-${row}`) * 0.3)
  }
  const filled = Easing.inOut(Easing.quad)(clamp01(p))
  const cells: string[] = []
  // Each cell flashes in the accent colour while it turns, so the sweep reads even between similar shots.
  const flashes: ReactNode[] = []
  const cw = 100 / cols, ch = 100 / rows
  for (let row = 0; row < rows; row++) {
    for (let col = 0; col < cols; col++) {
      const local = clamp01((filled - rank(col, row) * stagger) / (1 - stagger))
      const a = Easing.out(Easing.cubic)(local)
      const glow = 4 * local * (1 - local)
      const rx = (Math.hypot(cw, ch * height / width) / 2) * a, ry = (Math.hypot(cw * width / height, ch) / 2) * a
      if (glow > 0.02) {
        flashes.push(dots
          ? <ellipse key={`${row}-${col}`} cx={(col + 0.5) * cw} cy={(row + 0.5) * ch} rx={rx} ry={ry} fill="none" stroke={o.accent} strokeOpacity={glow} vectorEffect="non-scaling-stroke" style={{ strokeWidth: 6 * o.u }} />
          : <rect key={`${row}-${col}`} x={col * cw} y={row * ch} width={cw + 0.05} height={ch + 0.05} fill={o.accent} fillOpacity={glow * 0.85} />)
      }
      if (a < 0.004) continue
      if (dots) cells.push(`<ellipse cx="${(col + 0.5) * cw}" cy="${(row + 0.5) * ch}" rx="${rx}" ry="${ry}" fill="white"/>`)
      else cells.push(`<rect x="${col * cw}" y="${row * ch}" width="${cw + 0.05}" height="${ch + 0.05}" fill="white" fill-opacity="${local >= 0.5 ? 1 : 0}"/>`)
    }
  }
  const mask = `url("data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" preserveAspectRatio="none">${cells.join("")}</svg>`)}")`
  const scale = dots ? interpolate(p, [0, 1], [1, 1.04], CLAMP) : 1
  return (
    <AbsoluteFill style={{ overflow: "hidden" }}>
      <div style={{ ...fill, transform: `scale(${scale})` }}>{from}</div>
      <div style={{ ...fill, WebkitMaskImage: mask, maskImage: mask, WebkitMaskSize: "100% 100%", maskSize: "100% 100%", WebkitMaskRepeat: "no-repeat", maskRepeat: "no-repeat" }}>{to}</div>
      <svg viewBox="0 0 100 100" preserveAspectRatio="none" style={{ ...fill, width: "100%", height: "100%" }} aria-hidden>{flashes}</svg>
    </AbsoluteFill>
  )
}

// ---------- iris (remocn iris-wipe) ---------------------------------------------------------

/** A cartoon iris closes on the point of interest, holds as a dot, then opens on the next scene. */
export function Iris({ p, from, to, o }: CutProps) {
  const at = `${o.x * 100}% ${o.y * 100}%`
  const hold = 12, cover = 150
  if (p < 0.5) {
    const v = Math.min(1, p / 0.5)
    const r = hold * (1 - v ** 3) + (cover - hold) * (1 - v) ** 5
    return <AbsoluteFill style={{ background: "#000" }}><AbsoluteFill style={{ clipPath: `circle(${r}% at ${at})` }}>{from}</AbsoluteFill></AbsoluteFill>
  }
  const r = interpolate(p, [0.5, 1], [0, cover], { ...CLAMP, easing: Easing.bezier(0.45, 0, 0.75, 0.6) })
  return <AbsoluteFill style={{ background: "#000" }}><AbsoluteFill style={{ clipPath: `circle(${r}% at ${at})` }}>{to}</AbsoluteFill></AbsoluteFill>
}

// ---------- hyperspace (remocn) -----------------------------------------------------------

type Star = { angle: number; logR: number; accent: boolean; weight: number }

function travelAt(p: number) {
  if (p <= 0.62) {
    const t = p / 0.62
    return { travel: 0.22 * t + 2.98 * t ** 4, speed: t ** 3 }
  }
  const q = (p - 0.62) / 0.38
  return { travel: 3.2 + 1.1 * (1 - (1 - q) ** 2), speed: 0.7 * (1 - q) }
}

function Starfield({ stars, progress, opacity, stride, o }: { stars: Star[]; progress: number; opacity: number; stride: number; o: CutOptions }) {
  const { width, height } = o
  const cx = width / 2, cy = height / 2
  const diag = Math.hypot(width, height) / 2
  const unit = Math.min(width, height) / 720
  const { travel, speed } = travelAt(progress)
  const tail = Math.min(0.94, 0.006 + 0.94 * speed ** 2)
  return (
    <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`} style={{ position: "absolute", inset: 0 }} aria-hidden>
      {stars.map((s, i) => {
        if (i % stride !== 0) return null
        const r = Math.exp(s.logR + travel), r0 = r * (1 - tail)
        if (r0 > diag * 1.05) return null
        const near = Math.min(1, r / (diag * 0.12))
        const cos = Math.cos(s.angle), sin = Math.sin(s.angle)
        return <line key={i} x1={cx + cos * r0} y1={cy + sin * r0} x2={cx + cos * r} y2={cy + sin * r} stroke={s.accent ? o.accent : "#FFFFFF"} strokeOpacity={(0.25 + 0.75 * near) * opacity} strokeWidth={(0.8 + s.weight * 2.4 * near) * unit} strokeLinecap="round" />
      })}
    </svg>
  )
}

/** A starfield stretches into a tunnel and lands on the next scene through a white flash. */
export function Hyperspace({ p, from, to, o }: CutProps) {
  const diag = Math.hypot(o.width, o.height) / 2
  const stars = useMemo<Star[]>(() => {
    const min = Math.log(Math.max(2, diag * 0.015)), max = Math.log(diag)
    return Array.from({ length: 220 }, (_, i) => ({
      angle: random(`hyper-${o.seed}-a-${i}`) * Math.PI * 2,
      logR: min + random(`hyper-${o.seed}-r-${i}`) * (max - min) - 3.2,
      accent: random(`hyper-${o.seed}-c-${i}`) < 0.14,
      weight: random(`hyper-${o.seed}-w-${i}`),
    }))
  }, [diag, o.seed])
  if (p < 0.62) {
    const t = p / 0.62
    return (
      <AbsoluteFill style={{ background: "#000", overflow: "hidden" }}>
        <AbsoluteFill style={{ transform: `scale(${1 + 0.42 * t ** 4})`, filter: `brightness(${interpolate(t, [0, 1], [1, 0.45], { ...CLAMP, easing: Easing.in(Easing.quad) })})` }}>{from}</AbsoluteFill>
        <Starfield stars={stars} progress={p} opacity={interpolate(t, [0, 0.45], [0, 1], CLAMP)} stride={1} o={o} />
        <AbsoluteFill style={{ background: "#FFFFFF", opacity: interpolate(t, [0.72, 1], [0, 1], { ...CLAMP, easing: Easing.in(Easing.quad) }) }} />
      </AbsoluteFill>
    )
  }
  const q = (p - 0.62) / 0.38
  const soft = Easing.bezier(0.22, 1, 0.36, 1)
  const blur = interpolate(q, [0, 0.75], [Math.min(o.width, o.height) * 0.018, 0], { ...CLAMP, easing: soft })
  return (
    <AbsoluteFill style={{ overflow: "hidden" }}>
      <AbsoluteFill style={{ transform: `scale(${interpolate(q, [0, 1], [1.06, 1], { ...CLAMP, easing: soft })})`, filter: blur > 0.1 ? `blur(${blur}px)` : undefined }}>{to}</AbsoluteFill>
      <Starfield stars={stars} progress={p} opacity={interpolate(q, [0, 0.45], [0.8, 0], CLAMP)} stride={5} o={o} />
      <AbsoluteFill style={{ background: "#FFFFFF", opacity: interpolate(q, [0, 0.1, 1], [1, 1, 0], { ...CLAMP, easing: Easing.inOut(Easing.sin) }) }} />
    </AbsoluteFill>
  )
}

// ---------- wipe, clock wipe, card flip, flash --------------------------------------------

/** A soft-edged wipe led by a line of light in the accent colour. */
export function Wipe({ p, from, to, o }: CutProps) {
  const e = Easing.inOut(Easing.cubic)(clamp01(p))
  const angle = { left: 270, right: 90, up: 0, down: 180 }[o.direction]
  const edge = 6
  const pos = -edge + e * (100 + 2 * edge)
  const mask = `linear-gradient(${angle}deg, #000 ${pos - edge}%, transparent ${pos + edge}%)`
  const glow = `linear-gradient(${angle}deg, transparent ${pos - edge * 1.2}%, color-mix(in srgb, ${o.accent} 70%, #fff) ${pos}%, transparent ${pos + edge * 1.2}%)`
  return (
    <AbsoluteFill style={{ overflow: "hidden" }}>
      <div style={{ ...fill, transform: `scale(${1 + 0.04 * e})` }}>{from}</div>
      <div style={{ ...fill, WebkitMaskImage: mask, maskImage: mask, transform: `scale(${1.04 - 0.04 * e})` }}>{to}</div>
      <div style={{ ...fill, background: glow, mixBlendMode: "screen", opacity: hump(p) }} />
    </AbsoluteFill>
  )
}

/** The next scene sweeps in like a clock hand from twelve. */
export function ClockWipe({ p, from, to, o }: CutProps) {
  const deg = Easing.inOut(Easing.cubic)(clamp01(p)) * 360
  const at = `${o.x * 100}% ${o.y * 100}%`
  const mask = `conic-gradient(from 0deg at ${at}, #000 ${Math.max(0, deg - 4)}deg, transparent ${deg}deg)`
  return (
    <AbsoluteFill style={{ overflow: "hidden" }}>
      <div style={fill}>{from}</div>
      <div style={{ ...fill, WebkitMaskImage: mask, maskImage: mask }}>{to}</div>
    </AbsoluteFill>
  )
}

/** The frame turns over like a card: the old scene on its front, the new one on its back. */
export function CardFlip({ p, from, to, o }: CutProps) {
  const e = Easing.inOut(Easing.cubic)(clamp01(p))
  const horizontal = o.direction === "left" || o.direction === "right"
  const sign = o.direction === "left" || o.direction === "up" ? -1 : 1
  const angle = e * 180 * sign
  const shrink = 1 - 0.18 * hump(p)
  const axis = horizontal ? "rotateY" : "rotateX"
  const shade = (a: number) => <div style={{ ...fill, background: "#000", opacity: Math.abs(Math.sin((a * Math.PI) / 180)) * 0.45 }} />
  return (
    <AbsoluteFill style={{ background: o.background, perspective: Math.max(o.width, o.height) * 1.6, overflow: "hidden" }}>
      <div style={{ ...fill, transformStyle: "preserve-3d", transform: `scale(${shrink}) ${axis}(${angle}deg)` }}>
        <div style={{ ...fill, backfaceVisibility: "hidden", overflow: "hidden", borderRadius: 24 * o.u * hump(p) }}>{from}{shade(angle)}</div>
        <div style={{ ...fill, backfaceVisibility: "hidden", overflow: "hidden", borderRadius: 24 * o.u * hump(p), transform: `${axis}(180deg)` }}>{to}{shade(angle - 180)}</div>
      </div>
    </AbsoluteFill>
  )
}

/** A bright flash covers the cut, with a small punch-in on each side. */
export function Flash({ p, from, to }: CutProps) {
  const white = Math.exp(-(((p - 0.5) / 0.16) ** 2))
  const scale = p < 0.5 ? 1 + 0.06 * Easing.in(Easing.quad)(p / 0.5) : 1.06 - 0.06 * Easing.out(Easing.quad)((p - 0.5) / 0.5)
  return (
    <AbsoluteFill style={{ overflow: "hidden" }}>
      <div style={{ ...fill, transform: `scale(${scale})`, filter: `brightness(${1 + white * 0.8})` }}>{p < 0.5 ? from : to}</div>
      <AbsoluteFill style={{ background: "#FFFFFF", opacity: Math.min(1, white * 1.05) }} />
    </AbsoluteFill>
  )
}

export const MORE_CUTS = {
  tapReveal: TapReveal,
  trackCut: TrackCut,
  lensZoom: LensZoom,
  glitch: Glitch,
  chromaSlide: ChromaSlide,
  liquid: Liquid,
  pixelSort: PixelSort,
  blinds: Blinds,
  pixelate: Pixelate,
  dots: (props: CutProps) => <Pixelate {...props} dots />,
  iris: Iris,
  hyperspace: Hyperspace,
  wipe: Wipe,
  clockWipe: ClockWipe,
  cardFlip: CardFlip,
  flash: Flash,
} satisfies Record<string, (props: CutProps) => React.ReactElement>
