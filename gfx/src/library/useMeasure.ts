import { useEffect, useState } from "react"
import { cancelRender, continueRender, delayRender } from "remotion"

// Load once per mount. Computing widths on a browser canvas avoids a reflow
// while the reveal is running, including when seeking into the last state.
export function useMeasure(font: string, text: string, weight = 700) {
  const [measure, setMeasure] = useState<((s: string) => number)>(() => s => s.length * 0.62)
  useEffect(() => {
    const handle = delayRender("Library font")
    let waiting = true
    const spec = `${weight} 100px "${font}"`
    document.fonts.load(spec, text).then(() => {
      if (!waiting) return
      const ctx = document.createElement("canvas").getContext("2d")!
      ctx.font = spec
      setMeasure(() => (s: string) => ctx.measureText(s).width / 100)
      waiting = false
      continueRender(handle)
    }).catch(cancelRender)
    return () => { if (waiting) { waiting = false; continueRender(handle) } }
  }, [text, font, weight])
  return measure
}
