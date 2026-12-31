import { useEffect, useRef, useState, type PointerEvent } from "react"
import { type Region } from "@/lib/api"

const clamp = (n: number, max = 1) => Math.min(max, Math.max(0, n))
const point = (e: PointerEvent<HTMLDivElement>) => {
  const box = e.currentTarget.getBoundingClientRect()
  return { x: clamp((e.clientX - box.left) / box.width), y: clamp((e.clientY - box.top) / box.height) }
}
function rect(a: ReturnType<typeof point>, b: ReturnType<typeof point>): Region {
  return { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), width: Math.abs(a.x - b.x), height: Math.abs(a.y - b.y) }
}

// The parent fits the decoded image exactly. Black bars live outside it.
export function FrameRegion({ region, onDraw }: { region?: Region | null; onDraw?: (region: Region) => void }) {
  const surface = useRef<HTMLDivElement>(null)
  useEffect(() => { surface.current?.focus({ preventScroll: true }) }, [])
  const start = useRef<ReturnType<typeof point> | null>(null)
  const [draft, setDraft] = useState<Region | null>(null)
  const box = draft ?? region
  const cancel = () => { start.current = null; setDraft(null) }
  return (
    <>
      {box && (
        <div
          aria-label="Выделенная область кадра"
          className="pointer-events-none absolute rounded-sm border-2 border-amber-400 ring-1 ring-black/60 shadow-[0_0_0_100vmax_rgb(0_0_0/0.24)]"
          style={{ left: box.x * 100 + "%", top: box.y * 100 + "%", width: box.width * 100 + "%", height: box.height * 100 + "%" }}
        />
      )}
      {onDraw && (
        <div
          ref={surface}
          tabIndex={0}
          role="application"
          aria-label="Выделение области. Стрелки перемещают рамку, Shift со стрелками меняет размер, Enter подтверждает"
          className="absolute inset-0 cursor-crosshair touch-none ring-2 ring-inset ring-amber-400 outline-none select-none"
          onPointerDown={(e) => {
            if (!e.isPrimary || e.button !== 0) return
            e.currentTarget.setPointerCapture(e.pointerId)
            start.current = point(e)
            setDraft(null)
          }}
          onPointerMove={(e) => {
            if (start.current && e.isPrimary) setDraft(rect(start.current, point(e)))
          }}
          onPointerCancel={cancel}
          onPointerUp={(e) => {
            if (!start.current || !e.isPrimary) return
            const r = rect(start.current, point(e))
            cancel()
            if (r.width * e.currentTarget.clientWidth >= 5 && r.height * e.currentTarget.clientHeight >= 5) onDraw(r)
          }}
          onKeyDown={(e) => {
            const r = draft ?? { x: 0.3, y: 0.4, width: 0.4, height: 0.2 }
            if (e.key === "Enter" && draft) { e.preventDefault(); cancel(); onDraw(draft); return }
            if (!e.key.startsWith("Arrow")) return
            e.preventDefault()
            e.stopPropagation()
            const dx = e.key === "ArrowRight" ? 0.02 : e.key === "ArrowLeft" ? -0.02 : 0
            const dy = e.key === "ArrowDown" ? 0.02 : e.key === "ArrowUp" ? -0.02 : 0
            setDraft(e.shiftKey
              ? { ...r, width: Math.max(0.04, clamp(r.width + dx, 1 - r.x)), height: Math.max(0.04, clamp(r.height + dy, 1 - r.y)) }
              : { ...r, x: clamp(r.x + dx, 1 - r.width), y: clamp(r.y + dy, 1 - r.height) })
          }}
        />
      )}
    </>
  )
}
