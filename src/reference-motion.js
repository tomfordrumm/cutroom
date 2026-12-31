import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const run = promisify(execFile);
const tool = fileURLToPath(new URL("../tools/reference_motion.py", import.meta.url));

// Spend at most 18 of the 35 sheet slots. Prefer a pair of successive
// gestures and changes that can be inspected before, during and after.
function highlights(actions, transitions, cuts) {
  function quality(a) {
    return Math.min(20, a.points) + (a.thirds ? 10 : 0) + (a.scale ? 9 : 0) + (a.hold ? 4 : 0);
  }
  const adjacent = actions.slice(1).map((b, i) => [actions[i], b])
    .filter(([a,b]) => b.start - a.end <= 8 && Math.min(a.points, b.points) >= 6 &&
      !cuts.some(i => i > a.end && i <= b.start))
    .sort(([a,b],[c,d]) => quality(c)+quality(d)-quality(a)-quality(b));
  const ranked = [...actions].sort((a,b) => quality(b)-quality(a));
  const scaled = ranked.filter(a => a.scale && a.points >= 6).slice(0, 1);
  const moves = [...new Set([...(adjacent[0] ?? []), ...scaled, ...ranked])].slice(0, 4);
  const changes = [...transitions].sort((a,b) => (b.end-b.start)-(a.end-a.start)).slice(0, 2);
  return new Set([...moves, ...changes]);
}

export async function measureMotion(dir, w, h, peaks, seconds) {
  const python = process.env.CUTROOM_PYTHON ?? "/opt/cutroom/py/bin/python3";
  try {
    const { stdout } = await run(python, ["-B", tool, String(w), String(h), JSON.stringify(peaks)], {
      cwd: dir, timeout: 30_000, killSignal: "SIGKILL", maxBuffer: 64 * 1024,
      env: { ...process.env, OPENBLAS_NUM_THREADS: "1", OMP_NUM_THREADS: "1" },
    });
    const { actions, transitions, cuts } = JSON.parse(stdout);
    const chosen = highlights(actions, transitions, cuts);
    const anchors = [];
    function timed(event) {
      const { start, end, peak, hold, ...fields } = event;
      const via = peak ?? Math.floor((start+end)/2);
      if (chosen.has(event)) anchors.push(start, via === end ? end-1 : via, end);
      return {
        from: seconds(start), ...(peak === undefined ? { via: seconds(via) } : { peak: seconds(peak) }),
        to: seconds(end), ...fields, ...(hold && { hold: seconds(hold) }),
      };
    }
    const detail = { actions: actions.map(timed), transitions: transitions.map(timed) };
    return { anchors, cuts: cuts.map(seconds), detail };
  } catch (error) {
    // Older installations can still produce the sheet without OpenCV.
    console.warn("Reference tracking unavailable, using frame changes only", error.code ?? error.name);
    return { anchors: [], cuts: peaks.map(seconds), detail: {} };
  }
}

// Only describe complete triples that the editor can see in the sheet.
// Never interpolate arbitrary strings from the editor workspace into a prompt.
export function motionSummary({ frames, actions, transitions }) {
  const index = new Map(frames.map(({ t }, i) => [t, i+1]));
  const numbers = (a, n) => Array.isArray(a) && a.length === n && a.every(x => Number.isFinite(x) && x >= 0 && x <= 100);
  const rows = [];
  if (Array.isArray(actions)) {
    for (const a of actions.slice(0, 10)) {
      if (!(a?.from < a?.via && a.via < a.to) || ![a.from,a.via,a.to].every(t => Number.isFinite(t) && index.has(t)) ||
          !Array.isArray(a.xy) || a.xy.length !== 3 || !a.xy.every(p => numbers(p, 2))) continue;
      const times = [a.from,a.via,a.to];
      const line = [
        "#" + times.map(t => index.get(t)).join("/") + " " + times.join("/") + "с",
        a.xy.map(p => p.join(",")).join("→"),
        numbers(a.scale,2) && "×1/" + a.scale.join("/"),
        numbers(a.thirds,3) && "путь " + a.thirds.join("/") + "%",
        Number.isFinite(a.hold) && a.hold > 0 && a.hold <= 1 && "стоп ≥" + a.hold + "с",
        a.wide === true && "весь план?",
      ].filter(Boolean).join(" ");
      if (line.length <= 135) rows.push(line);
      if (rows.length === 4) break;
    }
  }
  const ranges = Array.isArray(transitions) ? transitions.slice(0,8)
    .filter(e => e?.from < e?.peak && e.peak <= e.to && [e.from,e.peak,e.to].every(t => Number.isFinite(t) && index.has(t)))
    .map(e => [e.from,e.peak,e.to].join("/")).slice(0,2) : [];
  return [
    rows.length && "Движения по порядку, выборочно (шаг 1/12 с). #кадры, секунды, центр группы точек x,y в % от левого верхнего угла, ×масштаб группы. Путь — доли за равные трети времени (рост — разгон, спад — торможение). Стоп — удержание после движения.",
    ...rows,
    ranges.length && "Возможная смена композиции (начало/пик/конец, с) " + ranges.join(", ") + ".",
    (rows.length || ranges.length) && "Сверь по JPEG, что именно движется. Группы могут быть разными или двигаться вместе с камерой. Перенеси порядок, длительности, масштаб и разгон подтверждённых действий в ритм своей речи.",
  ].filter(Boolean).join("\n");
}
