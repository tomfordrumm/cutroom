import { useLayoutEffect } from "react"
import { continueRender, delayRender } from "remotion"

// Inspect the actual, font-loaded overlay DOM only in isolated review stills.
// Ignore invisible nodes. Never send text, styles or component code to the log.
export function useLayoutCheck(id: string | null, frame: number, u: number, shot: number) {
  useLayoutEffect(() => {
    if (!id) return
    const handle = delayRender("Cutroom: проверка отступов")
    let cancelled = false
    document.fonts.ready.then(() => {
      if (cancelled) return
      try {
        const measures: { panel: number; bottom: number; min: number; explicit: boolean }[] = []
        const root = document.querySelector<HTMLElement>("[data-cutroom-root]")
        if (!root) return
        const units = u * root.getBoundingClientRect().height / root.offsetHeight
        if (!(units > 0)) return
        const visible = (el: HTMLElement) => {
          for (let p: HTMLElement | null = el; p && p !== root; p = p.parentElement) {
            const css = getComputedStyle(p)
            if (Number(css.opacity) < 0.6 || css.visibility === "hidden" || css.display === "none") return false
          }
          return true
        }
        let number = 0
        for (const panel of Array.from(root.querySelectorAll<HTMLElement>("div, section, article, [data-cutroom-inset]"))) {
          const box = panel.getBoundingClientRect()
          const declared = panel.getAttribute("data-cutroom-inset")
          const css = getComputedStyle(panel)
          if (declared === null && (box.width < 220 * units || box.height < 130 * units ||
              parseFloat(css.borderTopLeftRadius) < 5 * u || css.backgroundColor === "rgba(0, 0, 0, 0)")) continue
          const min = declared === null ? 16 : Number(declared)
          if (!(min > 0) || !visible(panel)) continue
          number++
          let last = -Infinity
          const walker = document.createTreeWalker(panel, NodeFilter.SHOW_TEXT)
          for (let node = walker.nextNode(); node; node = walker.nextNode()) {
            const el = node.parentElement
            if (!node.textContent?.trim() || !el || !visible(el) || el.closest("svg,[data-cutroom-ignore]")) continue
            const range = document.createRange()
            range.selectNodeContents(node)
            for (const line of Array.from(range.getClientRects())) {
              if (line.width && line.height && line.right > box.left && line.left < box.right) last = Math.max(last, line.bottom)
            }
          }
          for (const el of Array.from(panel.querySelectorAll<HTMLElement>("button,img,[data-cutroom-content]"))) {
            if (visible(el) && !el.closest("[data-cutroom-ignore]")) last = Math.max(last, el.getBoundingClientRect().bottom)
          }
          if (Number.isFinite(last)) measures.push({ panel: number, bottom: Math.round((box.bottom - last) / units), min, explicit: declared !== null })
        }
        console.log("CUTROOM_INSETS:" + JSON.stringify({ shot, frame, measures }))
      } finally {
        cancelled = true
        continueRender(handle)
      }
    })
    return () => { if (!cancelled) { cancelled = true; continueRender(handle) } }
  }, [id, frame, u, shot])
}
