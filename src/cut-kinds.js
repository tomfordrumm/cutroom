// Transitions on the joins of the author's video: the kinds gfx can draw, the
// roles a join plays, and a taste pack's palette of kinds per role. No
// dependencies, so packs.js and graphics.js can both use it.

/** Every kind with its usual length in seconds. */
export const CUT_TRANSITIONS = Object.freeze({
  flash: 0.3, glitch: 0.35, dissolve: 0.4, whip: 0.4, chromaSlide: 0.45, wipe: 0.5, zoomBlur: 0.5, focusPull: 0.5,
  lensZoom: 0.6, pageTurn: 0.55, pushThrough: 0.6, pixelate: 0.65, dots: 0.65, clockWipe: 0.65, cardFlip: 0.65,
  liquid: 0.8, blinds: 0.75, lightLeak: 0.75, pixelSort: 0.85, iris: 1, paperTear: 1, hyperspace: 1.3,
  // WebGL shaders over the two frames (gfx/src/library/shader-cuts.ts).
  datamosh: 0.5, morph: 0.7, shatter: 0.8, swirl: 0.8, ripple: 0.9, tiles: 1, dust: 1, burn: 1,
});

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
    const unknown = kinds.filter((kind) => !Object.hasOwn(CUT_TRANSITIONS, kind));
    if (unknown.length) problems.push(`cuts.${role}: нет видов ${unknown.join(", ")} (есть ${Object.keys(CUT_TRANSITIONS).join(", ")}).`);
    palette[role] = [...new Set(kinds.filter((kind) => Object.hasOwn(CUT_TRANSITIONS, kind)))];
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
    if (joins[i].kind === joins[i - 1].kind) warnings.push(`${where(joins[i])}: ${joins[i].kind} уже стоит на предыдущем переходе — возьми другой вид или оставь стык жёстким.`);
  }
  return warnings;
}
