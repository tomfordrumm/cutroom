// One curve for Remotion and the geometry checks. All intervals are [from,to).
export function zoomScale(frame: number, from: number, to: number, props: Record<string, unknown>) {
  if (frame < from || frame >= to) return 1
  const push = props.mode === "push"
  const target = typeof props.scale === "number" ? props.scale : push ? 1.09 : 1.15
  if (push) {
    const end = typeof props.rampEnd === "number" ? props.rampEnd : to
    const t = Math.min(1, (frame - from) / Math.max(1, end - 1 - from))
    return 1 + (target - 1) * (t * t * (3 - 2 * t))
  }
  const ease = Math.max(1, Math.min(10, Math.floor((to - from) / 3)))
  const t = Math.min(1, (frame - from) / ease, (to - frame) / ease)
  return 1 + (target - 1) * (1 - (1 - t) ** 3)
}
