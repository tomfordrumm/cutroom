// The same frame for the drawn press and the review triptych. Time is local
// to the placed overlay (after the cut). Zero is a valid explicit timestamp.
export function cueFrame(at, fps, frames) {
  const peak = Number.isFinite(at) ? Math.round(at * fps) : Math.round(frames * 0.55);
  return Math.max(0, Math.min(frames - 1, peak));
}
