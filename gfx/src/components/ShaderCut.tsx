// A shader transition across a join of two pieces (library/shader-cuts.ts).
// Both pieces play hidden underneath; OffthreadVideo hands every decoded frame
// to onVideoFrame, and the canvas redraws from the latest frame of each. Remotion
// waits for both frames before it takes the picture, so the last redraw is the
// one with both current frames. Without WebGL the join falls back to a dissolve.
import { useCallback, useLayoutEffect, useRef, useState } from "react"
import { AbsoluteFill, useCurrentFrame, useVideoConfig } from "remotion"
import { BaseVideo } from "./BaseVideo"
import { useStage } from "../library/common"
import { SHADER_CUTS, type ShaderKind } from "../library/shader-cuts"
import { Transition, type Direction } from "../library/transitions"
import type { VideoPiece } from "../types"

const VERTEX = `#version 300 es
in vec2 a_pos;
out vec2 v_uv;
void main() {
  v_uv = vec2(a_pos.x * 0.5 + 0.5, 0.5 - a_pos.y * 0.5);
  gl_Position = vec4(a_pos, 0.0, 1.0);
}`

const fill = { width: "100%", height: "100%", objectFit: "cover" } as const

/** "#rgb", "#rrggbb" or "rgb(r, g, b)" as 0–1; anything else a soft blue. */
function rgb(color: string): [number, number, number] {
  const hex = color.trim().match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i)?.[1]
  if (hex) {
    const full = hex.length === 3 ? [...hex].map((c) => c + c).join("") : hex
    return [0, 2, 4].map((i) => parseInt(full.slice(i, i + 2), 16) / 255) as [number, number, number]
  }
  const parts = color.match(/rgba?\(\s*([\d.]+)[ ,]+([\d.]+)[ ,]+([\d.]+)/i)
  if (parts) return [1, 2, 3].map((i) => Number(parts[i]) / 255) as [number, number, number]
  return [0.56, 0.71, 1]
}

type Gl = { gl: WebGL2RenderingContext; program: WebGLProgram; textures: [WebGLTexture, WebGLTexture] }

function compile(gl: WebGL2RenderingContext, fragment: string): Gl {
  const shader = (type: number, source: string) => {
    const s = gl.createShader(type)!
    gl.shaderSource(s, source)
    gl.compileShader(s)
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(`shader: ${gl.getShaderInfoLog(s)}`)
    return s
  }
  const program = gl.createProgram()!
  gl.attachShader(program, shader(gl.VERTEX_SHADER, VERTEX))
  gl.attachShader(program, shader(gl.FRAGMENT_SHADER, fragment))
  gl.linkProgram(program)
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(`shader link: ${gl.getProgramInfoLog(program)}`)
  gl.useProgram(program)
  const buffer = gl.createBuffer()
  gl.bindBuffer(gl.ARRAY_BUFFER, buffer)
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW)
  const pos = gl.getAttribLocation(program, "a_pos")
  gl.enableVertexAttribArray(pos)
  gl.vertexAttribPointer(pos, 2, gl.FLOAT, false, 0, 0)
  const texture = (unit: number, name: string) => {
    const t = gl.createTexture()!
    gl.activeTexture(gl.TEXTURE0 + unit)
    gl.bindTexture(gl.TEXTURE_2D, t)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
    gl.uniform1i(gl.getUniformLocation(program, name), unit)
    return t
  }
  return { gl, program, textures: [texture(0, "u_from"), texture(1, "u_to")] }
}

export type ShaderCutProps = {
  kind: ShaderKind
  /** The two pieces and the composition frame their local frame 0 is. */
  a: VideoPiece
  b: VideoPiece
  at: number
  /** Frames of the transition. */
  length: number
  direction?: Direction
  seed?: number | string
  x?: number
  y?: number
}

export function ShaderCut({ kind, a, b, at, length, direction = "left", seed, x = 0.5, y = 0.42 }: ShaderCutProps) {
  const frame = useCurrentFrame()
  const { width, height } = useVideoConfig()
  const { accent } = useStage()
  const [failed, setFailed] = useState(false)
  const glRef = useRef<Gl | null>(null)
  const frames = useRef<[HTMLImageElement | null, HTMLImageElement | null]>([null, null])
  const progress = useRef(0)
  progress.current = Math.min(1, Math.max(0, (frame + 0.5) / length))
  const seedNumber = typeof seed === "number" ? seed : [...String(seed ?? "7")].reduce((n, c) => (n * 31 + c.charCodeAt(0)) % 9973, 7)

  const draw = useCallback(() => {
    const state = glRef.current
    const [from, to] = frames.current
    if (!state || !from || !to) return
    const { gl, program, textures } = state
    const uniform = (name: string) => gl.getUniformLocation(program, name)
    for (const [i, img] of [from, to].entries()) {
      gl.activeTexture(gl.TEXTURE0 + i)
      gl.bindTexture(gl.TEXTURE_2D, textures[i])
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, img)
    }
    gl.viewport(0, 0, width, height)
    gl.uniform1f(uniform("u_progress"), progress.current)
    gl.uniform1f(uniform("u_aspect"), width / height)
    gl.uniform2f(uniform("u_center"), x, y)
    gl.uniform1f(uniform("u_seed"), seedNumber % 97)
    SHADER_CUTS[kind].set?.(gl, uniform, { direction, seed: seedNumber, accent: rgb(accent), width, height })
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4)
  }, [kind, width, height, x, y, seedNumber, direction, accent])

  const canvasRef = useCallback((canvas: HTMLCanvasElement | null) => {
    if (!canvas || glRef.current) return
    try {
      const gl = canvas.getContext("webgl2", { preserveDrawingBuffer: true, premultipliedAlpha: false, antialias: false })
      if (!gl) throw new Error("no webgl2")
      glRef.current = compile(gl, SHADER_CUTS[kind].fragment)
    } catch (error) {
      console.error(`ShaderCut ${kind}:`, error)
      setFailed(true)
    }
  }, [kind])

  useLayoutEffect(draw, [draw, frame])
  const onFrom = useCallback((img: CanvasImageSource) => { frames.current[0] = img as HTMLImageElement; draw() }, [draw])
  const onTo = useCallback((img: CanvasImageSource) => { frames.current[1] = img as HTMLImageElement; draw() }, [draw])

  const clip = (piece: VideoPiece, onVideoFrame?: (img: CanvasImageSource) => void) => (
    <BaseVideo muted src={piece.url} trimBefore={Math.max(0, Math.round(piece.offset + at))} style={fill} onVideoFrame={onVideoFrame} />
  )
  if (failed) {
    return <Transition kind="dissolve" from={clip(a)} to={clip(b)} start={0} end={length} />
  }
  return (
    <AbsoluteFill>
      <AbsoluteFill style={{ opacity: 0 }}>{clip(a, onFrom)}</AbsoluteFill>
      <AbsoluteFill style={{ opacity: 0 }}>{clip(b, onTo)}</AbsoluteFill>
      <canvas ref={canvasRef} width={width} height={height} style={{ position: "absolute", inset: 0, width: "100%", height: "100%" }} />
    </AbsoluteFill>
  )
}
