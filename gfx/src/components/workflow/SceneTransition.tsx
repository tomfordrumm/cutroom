import React, { useLayoutEffect, useRef, type ReactNode } from "react"
import { continueRender, delayRender } from "remotion"
import { travel, ramp } from "../workflowMotion"

// Reconstruct the outgoing layout in the same viewport. A Remotion tab can
// visit frames in any order, so no geometry is read from the previous frame.
export function SceneTransition({
  source,
  children,
  matches,
  progress,
}: {
  source: ReactNode
  children: ReactNode
  matches: Map<string, "picture" | "cell">
  progress: number
}) {
  const before = useRef<HTMLDivElement>(null)
  const after = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const a = before.current,
      b = after.current
    if (!a || !b || !matches.size || progress >= 1) return
    const handle = delayRender("Cutroom: shared scene elements")
    let cancelled = false
    const changed: HTMLElement[] = []
    // Child layout effects fit the two stages first, using the same font promise.
    document.fonts.ready.then(() => {
      if (cancelled) return
      try {
        const sources = new Map(
          Array.from(a.querySelectorAll<HTMLElement>("[data-scene-id]"), (el) => [el.dataset.sceneId, el] as const),
        )
        for (const target of b.querySelectorAll<HTMLElement>("[data-scene-id]")) {
          const id = target.dataset.sceneId!
          const kind = matches.get(id),
            source = sources.get(id)
          if (!kind || !source) continue
          const copy = target.querySelector<HTMLElement>("[data-scene-copy]")
          const priorCopy = source.querySelector<HTMLElement>("[data-scene-copy]")
          const sameText = priorCopy && copy && priorCopy.textContent === copy.textContent &&
            (kind === "cell" || priorCopy.dataset.sceneCopy === copy.dataset.sceneCopy)
          if (!sameText && copy) {
            // Wait for the incoming picture to clear the new caption.
            copy.style.opacity = String(target.hasAttribute("data-moving-cell") ? ramp(progress, 0.72, 1) : progress)
            changed.push(copy)
          }
          const selectors = kind === "picture" ? ["[data-scene-picture]"] : []
          if (sameText) selectors.push("[data-scene-copy]")
          for (const selector of selectors) {
            const from = source.querySelector<HTMLElement>(selector),
              to = target.querySelector<HTMLElement>(selector)
            if (!from || !to) continue
            const move = travel(
              from.getBoundingClientRect(),
              to.getBoundingClientRect(),
              progress,
              to.offsetWidth,
              to.offsetHeight,
            )
            if (!move) continue
            to.style.transform = "translate(" + move.x + "px," + move.y + "px) scale(" + move.scale + ")"
            changed.push(to)
          }
        }
      } finally {
        continueRender(handle)
        cancelled = true
      }
    })
    return () => {
      for (const node of changed) {
        node.style.removeProperty("transform")
        node.style.removeProperty("opacity")
      }
      if (!cancelled) {
        cancelled = true
        continueRender(handle)
      }
    }
  })
  return (
    <>
      {source && (
        <div
          aria-hidden="true"
          ref={before}
          style={{ position: "absolute", inset: 0, visibility: "hidden", pointerEvents: "none" }}
        >
          {source}
        </div>
      )}
      <div ref={after} style={{ position: "absolute", inset: 0 }}>
        {children}
      </div>
    </>
  )
}
