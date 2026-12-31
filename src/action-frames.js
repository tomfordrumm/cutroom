import { cueFrame } from "../gfx/src/library/cue-timing.js";
import { sourceToProgram } from "./timeline.js";

// Unlike interval endpoints, an action must be inside a retained frame.
export function actionTime(segments, at) {
  return segments.some(s => s.sourceStart <= at && at < s.sourceEnd)
    ? sourceToProgram(segments, at) : null;
}

// Keep the same three composites per scene. A button can be pressed for
// only a few frames, and the 90% sample can already be in the next shot.
export function actionFrames(scene, from, to, {fps, timeline, overlays, audio = []}) {
  const overview = [0.12, 0.5, 0.9].map((share, i) =>
    Math.min(to - 3 + i, Math.max(from + i, from + Math.round((to - from) * share))));
  let press, origin;
  if (Number.isFinite(scene.actionAt)) {
    const t = actionTime(timeline.segments, scene.actionAt);
    if (t == null) return {frames:overview, missed:"cut"};
    press = Math.round(t * fps);
    origin = "marker";
  } else {
    // Match the native press peaks (Workflow.tsx and workflow/Records.tsx).
    // Infer only one unambiguous action owned by the scene.
    const sends = overlays.filter(o => o.type === "workflow" && o.props.step === "send" &&
      scene.overlays?.includes(o.id) && o.from >= from && o.to <= to);
    const cues = overlays.filter(o => (o.type === "pack" || o.type === "custom") &&
      o.component === "ClickCue" && scene.overlays?.includes(o.id) && o.from >= from && o.to <= to);
    if (sends.length + cues.length > 1) return {frames:overview};
    if (cues.length === 1) {
      const cue = cues[0];
      // Retain the scene bounds: the result often follows the cursor's exit.
      press = cue.from + cueFrame(cue.props?.at, fps, cue.to - cue.from);
      origin = "cue";
    } else if (sends.length === 1) {
      const send = sends[0];
      from = send.from;
      to = send.to;
      press = from + Math.round((to - from - 1) * (send.props.workflowStyle ? 0.635 : 0.65));
      origin = "send";
    } else {
      // A single editorial click is a hint, never proof of a real press.
      // Use program frames from the placed mix, not the original time.
      if (scene.purpose !== "demonstration" || scene.frame !== "graphic")
        return {frames:overview};
      const clicks = audio.filter(a => a.type === "sfx" && a.volume !== 0 &&
        from <= a.from && a.from < to && (/^sounds\/click\//.test(a.file) ||
          /^library\/sfx\/(?:mouse[ _-]?)?click(?:[ _-]?\d+)?\.(?:wav|mp3|ogg|m4a)$/i.test(a.file)));
      if (clicks.length !== 1) return {frames:overview};
      press = clicks[0].from;
      origin = "click";
    }
  }
  if (press <= from || press >= to - 1) return {frames:overview, missed:"edge"};
  // An editorial accent may refer to a later detail. Keep the entrance
  // in view when the mark is approximate so it cannot hide the setup.
  const before = origin === "click" ? Math.min(overview[0], press - 1) :
    Math.max(from, press - Math.max(1, Math.round(fps * 0.45)));
  // Keep the payoff near the end even if the click comes early (e.g. the
  // student replies after seeing the lesson, not immediately on press).
  const after = Math.min(to - 1, Math.max(from + Math.round((to - from) * 0.9),
    press + Math.max(1, Math.round(fps * 0.7))));
  return {frames:[before,press,after], origin};
}
