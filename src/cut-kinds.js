// Transitions on the joins of the author's video: the kinds gfx can draw, the
// roles a join plays, and a taste pack's palette of kinds per role. No
// dependencies, so packs.js and graphics.js can both use it.

/** Every kind with its usual length in seconds. */
export const CUT_TRANSITIONS = Object.freeze({
  flash: 0.3, glitch: 0.35, dissolve: 0.4, whip: 0.4, chromaSlide: 0.45, wipe: 0.5, zoomBlur: 0.5, focusPull: 0.5,
  lensZoom: 0.6, pageTurn: 0.55, pushThrough: 0.6, pixelate: 0.65, dots: 0.65, clockWipe: 0.65, cardFlip: 0.65,
  liquid: 0.8, blinds: 0.75, lightLeak: 0.75, pixelSort: 0.85, iris: 1, paperTear: 1, hyperspace: 1.3,
  trackCut: 0.4, tapReveal: 0.5,
  // WebGL shaders over the two frames (gfx/src/library/shader-cuts.ts).
  datamosh: 0.5, morph: 0.7, shatter: 0.8, swirl: 0.8, ripple: 0.9, tiles: 1, dust: 1, burn: 1,
});

/**
 * `punch`: no transition, a hard cut to a closer framing of the same shot
 * (and back at the next punch), so the jump reads as a camera change. Drawn
 * as a scale on the video, not as a transition window.
 */
export const PUNCH = "punch";
export const PUNCH_SCALE = 1.2;
export const PUNCH_LIMITS = [1.05, 1.5];
export const isCutKind = (kind) => kind === PUNCH || Object.hasOwn(CUT_TRANSITIONS, kind);
// Drawn from the decoded frames in WebGL: a punched-in piece shows wide in them.
const SHADER_KINDS = new Set(["datamosh", "morph", "shatter", "swirl", "ripple", "tiles", "dust", "burn"]);

/**
 * What a join does in the story: `jump` hides a jump cut inside one thought,
 * `turn` marks a new thought or topic, `accent` is the rare loud moment.
 */
export const CUT_ROLES = ["jump", "turn", "accent"];
export const DEFAULT_ACCENT_MAX = 2;

/**
 * pack.json `cuts`: { jump: [kinds], turn: [kinds], accent: [kinds], accentMax? },
 * the first kind of a role its default. null when the pack sets none.
 */
export function readCutPalette(raw, problems) {
  if (raw === undefined) return null;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) { problems.push("cuts: объект { jump, turn, accent } со списками видов переходов."); return null; }
  const palette = {};
  for (const role of CUT_ROLES) {
    const kinds = raw[role] ?? [];
    if (!Array.isArray(kinds)) { problems.push(`cuts.${role}: список видов.`); palette[role] = []; continue; }
    const unknown = kinds.filter((kind) => !isCutKind(kind));
    if (unknown.length) problems.push(`cuts.${role}: нет видов ${unknown.join(", ")} (есть ${[PUNCH, ...Object.keys(CUT_TRANSITIONS)].join(", ")}).`);
    palette[role] = [...new Set(kinds.filter(isCutKind))];
  }
  for (const key of Object.keys(raw)) if (![...CUT_ROLES, "accentMax"].includes(key)) problems.push(`cuts.${key}: такой роли нет (есть ${CUT_ROLES.join(", ")}, accentMax).`);
  const accentMax = raw.accentMax ?? DEFAULT_ACCENT_MAX;
  if (!Number.isInteger(accentMax) || accentMax < 0 || accentMax > 10) problems.push("cuts.accentMax: сколько акцентных переходов на ролик, 0–10.");
  palette.accentMax = Number.isInteger(accentMax) ? accentMax : DEFAULT_ACCENT_MAX;
  return palette;
}

/** The role of a cut: its own `role`, else the first role of the palette that has its kind. */
export function cutRole(cut, palette) {
  if (cut.role) return cut.role;
  return CUT_ROLES.find((role) => palette?.[role]?.includes(cut.kind)) ?? null;
}

/**
 * Advice on placed cuts (joins sorted by `a`): kinds outside the pack's palette,
 * too many accents, the same kind twice in a row. Warnings, not errors:
 * the author may ask for any kind.
 */
export function cutWarnings(joins, palette) {
  const warnings = [];
  const where = (join) => `cuts: стык у ${join.at} с`;
  if (palette) {
    for (const join of joins) {
      const role = cutRole(join, palette);
      if (!role || !palette[role].includes(join.kind)) {
        const allowed = role ? palette[role] : CUT_ROLES.flatMap((r) => palette[r]);
        warnings.push(`${where(join)}: ${join.kind} нет в палитре пакета${role ? ` для ${role}` : ""} (${allowed.join(", ") || "пусто"}). Ставь его, только если так просил автор.`);
      }
    }
    const accents = joins.filter((join) => cutRole(join, palette) === "accent");
    if (accents.length > palette.accentMax) warnings.push(`cuts: акцентных переходов ${accents.length}, пакет советует не больше ${palette.accentMax} на ролик. Оставь самые сильные повороты.`);
  }
  for (let i = 1; i < joins.length; i++) {
    // Punches alternate close and wide: several in a row are one device.
    if (joins[i].kind === joins[i - 1].kind && joins[i].kind !== PUNCH) warnings.push(`${where(joins[i])}: ${joins[i].kind} уже стоит на предыдущем переходе — возьми другой вид или оставь стык жёстким.`);
  }
  return warnings;
}

/**
 * Framing of each piece of the cut: a punch join toggles the piece after it
 * between wide and close; any other join goes back to wide. Close pieces are
 * centred on the author's face over the piece (`faces`: program-time samples
 * { t, box: [x, y, w, h] }), else on the punch's own x/y, else the upper
 * middle. -> [{ piece, start, end, scale, x, y }] in program seconds, close
 * pieces only.
 */
export function punchFraming(joins, segments, faces = []) {
  const byJoin = new Map(joins.map((join) => [join.a, join]));
  const out = [];
  let close = false;
  for (let i = 1; i < segments.length; i++) {
    const join = byJoin.get(i - 1);
    close = join?.kind === PUNCH ? !close : false;
    if (!close) continue;
    const { programStart: start, programEnd: end } = segments[i];
    const centre = faceCentre(faces, start, end);
    out.push({
      piece: i, start, end,
      scale: join.scale ?? PUNCH_SCALE,
      x: join.x ?? centre?.x ?? 0.5,
      y: join.y ?? centre?.y ?? 0.4,
    });
  }
  return out;
}

/** Median face centre over program seconds [start, end], or null without a face there. */
function faceCentre(faces, start, end) {
  const inside = (faces ?? []).filter((f) => f.box && f.t >= start - 0.2 && f.t <= end + 0.2);
  if (!inside.length) return null;
  const median = (values) => values.sort((a, b) => a - b)[Math.floor(values.length / 2)];
  const round = (v) => Math.round(v * 1000) / 1000;
  return { x: round(median(inside.map((f) => f.box[0] + f.box[2] / 2))), y: round(median(inside.map((f) => f.box[1] + f.box[3] / 2))) };
}

/** Scale and origin of the video at program second `t` from punchFraming, wide outside close pieces. */
export function framingAt(framing, t) {
  const f = (framing ?? []).find((p) => t >= p.start && t < p.end);
  return f ? { scale: f.scale, x: f.x, y: f.y } : { scale: 1, x: 0.5, y: 0.5 };
}

/**
 * One scale-around-a-point standing for `outer` applied over `inner`, both
 * { scale, x, y } as fractions of the frame: what the eye sees of a zoom on a
 * punched-in shot.
 */
export function composeScale(outer, inner) {
  const scale = outer.scale * inner.scale;
  if (Math.abs(scale - 1) < 1e-9) return { scale: 1, x: 0.5, y: 0.5 };
  const at = (axis) => (outer.scale * (1 - inner.scale) * inner[axis] + (1 - outer.scale) * outer[axis]) / (1 - scale);
  return { scale, x: at("x"), y: at("y") };
}

/** A shader transition next to a close piece draws it wide: the framing jumps on the transition. */
export function punchWarnings(joins, framing) {
  const close = new Set(framing.map((f) => f.piece));
  return joins.filter((join) => SHADER_KINDS.has(join.kind) && (close.has(join.a) || close.has(join.a + 1)))
    .map((join) => `cuts: у ${join.at} с шейдерный переход ${join.kind} рядом с крупным планом после punch — на переходе кадр станет общим и прыгнет. Возьми здесь не шейдерный вид или убери punch.`);
}
