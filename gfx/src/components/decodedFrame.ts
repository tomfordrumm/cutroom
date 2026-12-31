// A render can span multiple readiness handles (fetch, then image decode).
// Keep one continuous handle for this instance until its own decoder fires.
export function holdFrame(frame: number, delay: (label: string) => number, resume: (id: number) => void) {
  const handle = delay("Base video frame " + frame)
  let pending = true
  return () => {
    if (!pending) return
    pending = false
    resume(handle)
  }
}
