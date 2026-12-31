type Span = { from: number; to: number; programFrames?: number }

// Sequence time is local. Only the enclosing edit can tell whether a clip
// actually borders another shot. Keep the old ramps without that context.
export function fullMediaOpacity(
  kind: "image" | "video", props: Record<string, unknown>, frame: number, duration: number, span: Span | null,
) {
  if (props.transparent === true || (kind === "video" && props.presenter === true)) return 1
  const programFrames = span?.programFrames
  const auto = kind === "video" && span != null && programFrames != null &&
    (props.motion == null || props.motion === "none") && props.fade == null && props.transition == null
  const enter = auto && span.from <= 0 && props.fadeIn == null ? 1 : frame / 6
  const exit = auto && span.to >= programFrames && props.fadeOut == null ? 1 : (duration - frame) / 6
  return Math.max(0, Math.min(1, enter, exit))
}
