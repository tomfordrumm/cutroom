// One editing run = one immutable version folder:
//
//   videos/<id>/sources/<file>                 uploaded recording
//   videos/<id>/analysis/<fingerprint>/        Whisper + take detection, reused by every version
//   videos/<id>/versions/vNNN/
//     request.json   what was asked (brief, comments, previous version)
//     context.json   source, analysis and settings for `cutroom` (src/cut.js)
//     AGENTS.md, CLAUDE.md, taste.md, review.json, transcript.md, dictionary.md, media.md   the agent's context
//     media/library/…, media/assets/…   files graphics.json uses, frozen with the version
//     decisions.json, overrides.json, graphics.json, custom/*.tsx, reply.md, dictionary.json, remember.json   the agent's answer
//     timeline.json  kept pieces and words on program time
//     edit.json      the recipe: source, settings, decisions, keeps, graphics (source of truth)
//     build.json     how it was built
//     out/cut.mp4 (no graphics), out/preview.mp4, out/report.json, out/final.mp4
import { createHash } from "node:crypto";
import { copyFile, cp, link, mkdir, readdir, readFile, rm, stat, symlink, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { analyze, createReport } from "@openroughcut/core";
import { assertSameSource, buildReviewPacket, DECISIONS_FORMAT, sourceFingerprint } from "@openroughcut/core/agent-review.js";
import { LAST_TAKE_DUPLICATE_MODE } from "@openroughcut/core/duplicate-modes.js";
import { probeMedia } from "@openroughcut/core/media.js";
import { keepsToSeconds, renderVideo } from "@openroughcut/core/render-video.js";
import { renderPieces } from "@openroughcut/core/render-pieces.js";
import { renderAudio } from "@openroughcut/core/render-audio.js";
import { run } from "@openroughcut/core/process.js";
import { learnedLibrary } from "./taste-learning.js";
import { withLearnedMotions } from "./motion-learning.js";
import { writeVisualContext } from "./visual-context.js";
import { visualScope, assertVisual, checkTimeline, seedVisual } from "./visual-revision.js";
import { materializeVisual, correction } from "./visual-plan.js";
import { autoReview, screenReview, screenDefects } from "./full-review.js";
import { observePreview } from "./observe.js";
import { transitionFeedback } from "./transition-feedback.js";
import { sceneOverview } from "./scene-overview.js";
import { currentReview } from "./review-key.js";
import { stageUsage } from "./stage-usage.js";
import { imagesSnapshot } from "./images.js";
import { agentStatus, AGENT_LABELS, normalizeAgentModels, runAgent, runDecision } from "./agent.js";
import { limitMessage } from "./agent-limit.js";
import { config, versionName, videoDir } from "./config.js";
import { addMessage, db, getSetting, getVideo, messageAttachments, now, updateJob, updateVideo } from "./db.js";
import { buildCut, exists, previewResolution, previewRun, previewSource, readRecording, baseRun, readAnswer, readJson, shortSideResolution, stopCutRender, writeJson } from "./cut.js";
import { detectFaces, facesSummary } from "./faces.js";
import { customComponents, graphicsMediaRefs, readGraphics, renderGraphicsVideo, reviewGraphics, safeArea, validateGraphics, weakTransitions } from "./graphics.js";
import { assetsDir, freezeMedia, listAssets, listLibrary, mediaMarkdown, versionVideoId } from "./library.js";
import { DEFAULT_PACK, resolvePack, snapshotPack, versionPack } from "./packs.js";
import { activeEntries, dictionaryMarkdown, ingestProposals, packetWithDictionary, whisperPrompt } from "./dictionary.js";
import { ensureModels, whisperModelId } from "./models.js";
import { masterAudio, masterGainDb, measureLoudness, MUSIC_DUCK, normalizeSound } from "./sound.js";
import { ensureSourceCopy } from "./source-copy.js";
import { ensureDirection, SCENES_FORMAT } from "./direction.js";
import { checkScenes, critiqueProblems, readScenes } from "./scenes.js";
import { enginesSnapshot, engineGuide, HYPERFRAMES } from "./engines.js";
import { ingestRemember } from "./proposals.js";
import { jobConcurrency, whisperThreads } from "./queue.js";
import { recordRun } from "./usage.js";
import { measureSilences, settleSilences, silencesMarkdown, storedSilences } from "./silences.js";
import { listSources } from "./sources.js";
import { snapshotReference } from "./reference.js";
import { STYLE_FILE, prepareReferenceInput, checkReferenceStyle } from "./reference-style.js";
import { ensureWaveform, programRangeToSource, versionTimeline } from "./timeline.js";
import { WORD_CUTS_VERSION, wordCutsMarkdown } from "./word-cuts.js";

const EDIT_FORMAT = "cutroom-edit-v1";

async function readText(file) { try { return await readFile(file, "utf8"); } catch { return ""; } }


export function analysisSettings() {
  const defaults = getSetting("defaults", {});
  return {
    transcribe: true,
    duplicateMode: LAST_TAKE_DUPLICATE_MODE,
    applyTextEdits: true,
    // Coughs, throat clearing, "эээ" between phrases: cut sounds that carry no words.
    removeNonVerbal: defaults.removeNonVerbal !== false,
    language: defaults.language || "ru",
    thresholdDb: Number(defaults.thresholdDb ?? -35),
    minimumSilence: Number(defaults.minimumSilence ?? 0.7),
    keepPause: Number(defaults.keepPause ?? 0.18),
  };
}

/** Gag pauses and lone fillers (src/word-cuts.js), frozen with a version: `defaults.gagPauses`, `defaults.removeFillers`. */
export function wordCutsSettings() {
  const defaults = getSetting("defaults", {});
  return { version: WORD_CUTS_VERSION, gagPauses: defaults.gagPauses !== false, removeFillers: defaults.removeFillers !== false };
}

function transcriptMarkdown(packet, sounds = [], silences = null, settings = null, wordCuts = null) {
  const lines = ["# Расшифровка по единицам", "", "id | начало–конец, с | текст | кем вырезано", "---|---|---|---"];
  for (const unit of packet.units) {
    lines.push(`${unit.id} | ${unit.start.toFixed(2)}–${unit.end.toFixed(2)} | ${unit.text.replace(/\|/g, "/")} | ${unit.cutBy ?? ""}`);
  }
  lines.push("", "# Кандидаты детектора дублей", "");
  if (!packet.candidates.length) lines.push("Детектор не нашёл повторных дублей.");
  for (const c of packet.candidates) {
    lines.push(`- ${c.id}: ${c.applied ? "ВЫРЕЗАН" : "предложение (не вырезан)"}; единицы ${c.units.join(", ") || "—"}; оставляет ${c.keptUnits.join(", ") || "—"}; причина: ${c.reason ?? "—"}${c.timed === false ? "; без точных границ слов" : ""}`);
    if (c.removedText) lines.push(`  - убирает: «${c.removedText}»`);
  }
  lines.push("", "# Звуки без слов", "", "Кашель, кряхтение, вдохи, «эээ» между фразами. Вырезанные уже убраны; остальные можно убрать через overrides.json (action remove).", "");
  if (!sounds.length) lines.push("Детектор не нашёл отдельных звуков без слов.");
  for (const sound of sounds) {
    lines.push(`- ${sound.start.toFixed(2)}–${sound.end.toFixed(2)} с: ${sound.applied ? "ВЫРЕЗАН" : "оставлен"}${sound.removedText ? `, распознано как «${sound.removedText}»` : ""}`);
  }
  if (settings) lines.push("", ...silencesMarkdown(silences, settings));
  if (settings && wordCuts) lines.push(...wordCutsMarkdown({ transcript: packet.transcript, silences: silences?.ranges ?? null, sounds, settings: { ...wordCuts, language: settings.language, minimumSilence: settings.minimumSilence } }));
  return `${lines.join("\n")}\n`;
}

/** Whisper + take detection once per recording; later versions reuse it. */
// The Whisper prompt is not part of the key: a new word would re-transcribe
// every recording. Words added later reach old recordings as replacements.
async function prepareAnalysis(videoId, sourcePath, { signal, step, frozen = null }) {
  const settings = frozen?.settings ?? analysisSettings();
  const model = whisperModelId(getSetting("whisperModel"));
  const fingerprint = await sourceFingerprint(sourcePath);
  const settingsHash = createHash("sha256").update(JSON.stringify(settings)).digest("hex").slice(0, 8);
  const key = `${fingerprint.sampleSha256.slice(0, 16)}-${model}-${settings.language}-${settingsHash}`;
  const dir = frozen?.analysisDir ?? path.join(videoDir(videoId), "analysis", key);
  const packetPath = path.join(dir, "review.json");
  const mediaPath = path.join(dir, "media.json");
  const soundsPath = path.join(dir, "sounds.json");
  // Analyses made before silences.json keep reading pauses from the audio at the fixed level.
  const silencesPath = path.join(dir, "silences.json");
  if (await exists(packetPath)) {
    const sounds = await exists(soundsPath) ? await readJson(soundsPath) : [];
    const silences = await exists(silencesPath) ? await readJson(silencesPath) : null;
    const media = await readJson(mediaPath);
    const faces = await ensureFaces(dir, sourcePath, media, { signal, step });
    const asr = await exists(path.join(dir, "asr.json")) ? await readJson(path.join(dir, "asr.json")) : { model };
    return { dir, packet: await readJson(packetPath), media, sounds, silences, faces, fingerprint, settings, asr, reused: true };
  }
  if (frozen) throw new Error("Сохранённый анализ недоступен. Проверь предыдущую версию.");
  await mkdir(dir, { recursive: true });
  step("models", "Проверяю модели Whisper");
  const models = await ensureModels(model, (message) => step("models", message));
  step("analyze", "Читаю звук и ищу паузы");
  const media = await probeMedia(sourcePath, { signal });
  const measured = await measureSilences(sourcePath, media, settings, { signal });
  // The picture is prepared while Whisper listens; its progress shows once Whisper is done.
  let listening = true;
  const looking = new AbortController();
  const stopLooking = () => looking.abort();
  signal?.addEventListener("abort", stopLooking, { once: true });
  const facesReady = ensureFaces(dir, sourcePath, media, { signal: looking.signal, step: (...args) => { if (!listening) step(...args); } });
  facesReady.catch(() => {});
  try {
    const prompt = whisperPrompt(activeEntries(videoId));
    const threads = whisperThreads({ set: config.whisperThreads, jobs: jobConcurrency(getSetting("jobConcurrency")) });
    const asrStarted = Date.now();
    // Whisper hears exactly what it heard before adaptive pauses: nothing is lost before it transcribes.
    const heard = await analyze(sourcePath, settings, {
      signal,
      media,
      models,
      whisper: { prompt, threads },
      dependencies: { detectSilences: storedSilences(measured.fixed) },
      onProgress: ({ message, percent }) => step("analyze", message, percent),
    });
    const silences = settleSilences(measured.choice, measured, {
      transcript: heard.transcription, duration: media.duration, minimumSilence: settings.minimumSilence, shortest: measured.shortest, levels: measured.levels, times: measured.times,
    });
    // Sounds without words follow the pauses the cut will use, as `cutroom cut` recomputes them.
    const analysis = silences.method === "fixed" ? heard : await analyze(sourcePath, { ...settings, thresholdDb: silences.thresholdDb }, {
      signal,
      media,
      models,
      speech: { transcript: heard.transcription, textEdits: heard.textEdits },
      dependencies: { detectSilences: storedSilences(silences.ranges) },
    });
    const packet = buildReviewPacket({
      inputPath: sourcePath,
      fingerprint,
      media,
      transcript: analysis.transcription,
      textEdits: analysis.textEdits,
      applied: analysis.appliedTextEdits,
      settings: { duplicateMode: settings.duplicateMode, textConfidence: settings.textConfidence ?? 0.9 },
      reviewPath: "review.json",
      outputPath: null,
      applyCommand: "Cutroom применяет decisions.json сам после завершения агента",
    });
    const sounds = (analysis.nonVerbal?.candidates ?? []).map(({ start, end, applied, removedText, confidence }) => ({
      start, end, applied: Boolean(applied), removedText: removedText || null, confidence: confidence ?? null,
    }));
    await writeJson(mediaPath, media);
    await writeJson(soundsPath, sounds);
    await writeJson(silencesPath, silences);
    listening = false;
    step("faces", "Ищу лицо в кадре");
    const faces = await facesReady;
    const asr = { model, prompt, threads, seconds: Math.round((Date.now() - asrStarted) / 1000) };
    await writeJson(path.join(dir, "asr.json"), asr);
    await writeJson(packetPath, packet);
    return { dir, packet, media, sounds, silences, faces, fingerprint, settings, asr, reused: false };
  } finally {
    signal?.removeEventListener("abort", stopLooking);
    stopLooking();
  }
}

/** Face track once per recording, next to the analysis. A failure leaves graphics unchecked, not the edit. */
async function ensureFaces(dir, sourcePath, media, { signal, step }) {
  const file = path.join(dir, "faces.json");
  if (await exists(file)) return readJson(file);
  step("faces", "Ищу лицо в кадре", 0);
  try {
    const copy = await ensureSourceCopy(dir, sourcePath, media, previewResolution(media), { signal, onProgress: (percent) => step("faces", "Готовлю запись для превью", percent) });
    const faces = await detectFaces(copy ?? sourcePath, media, { signal, onProgress: (percent) => step("faces", "Ищу лицо в кадре", percent) });
    await writeJson(file, faces);
    return faces;
  } catch (error) {
    if (signal?.aborted) throw error;
    console.error(`faces: ${error.message}`);
    return null;
  }
}

function layoutMarkdown(media, faces, pack) {
  const { width, height } = media;
  const safe = safeArea(width, height);
  const px = (v) => Math.round(v);
  return [
    "# Раскладка кадра",
    "",
    `Кадр ${width}×${height}. Безопасная зона площадки (интерфейс Shorts, Reels, TikTok или YouTube закрывает края): сверху ${px(safe.top)} px, снизу ${px(safe.bottom)} px, слева и справа ${px(safe.left)} px. Важный текст и графика — внутри неё.`,
    "",
    "## Лицо автора",
    "",
    facesSummary(faces),
    "",
    "Полный трек — `faces.json` (секунды исходника, рамки в долях кадра [x, y, ширина, высота, уверенность]). Встроенные элементы с `position: \"auto\"` сами встают выше или ниже лица и над субтитрами. Проверка — `cutroom gfx review`.",
    "",
    "## Пакет вкуса",
    "",
    pack ? `${pack.name} ${pack.version}: \`pack/instructions/README.md\`. Компоненты пакета: ${pack.components.join(", ") || "нет"}${Object.keys(pack.replaces).length ? `; заменяют встроенные: ${Object.entries(pack.replaces).map(([type, name]) => `${type} → ${name}`).join(", ")}` : ""}.` : "Пакет не подключён: только встроенные элементы и тема по умолчанию.",
    "",
    ...looksMarkdown(pack),
    ...cutsMarkdown(pack),
    "## Иллюстрации",
    "",
    pack?.illustrations?.length ? `В пакете ${pack.illustrations.length} готовых картинок предметов, людей и эмоций: список — \`illustrations.md\`, листы с id — \`cutroom gfx illustrations\`.` : "В пакете нет готовых иллюстраций: персонажей и предметы не рисуй, показывай интерфейс из набора, материалы автора или типографику.",
    "",
  ].join("\n");
}

const ROLE_TEXT = {
  jump: "прикрыть джампкат внутри одной мысли",
  turn: "смена мысли или темы после вырезанного куска",
  accent: "редкий яркий поворот",
};

/** The pack's palette of transitions for the author's joins (pack.json `cuts`). */
function cutsMarkdown(pack) {
  const palette = pack?.cuts;
  const lines = ["## Переходы на стыках", ""];
  if (!palette) {
    lines.push("Пакет не задаёт палитру переходов: выбирай вид по роли стыка из `guide/elements.md` (раздел `cuts`), сдержанно.", "");
    return lines;
  }
  lines.push("Палитра пакета: на склейки автора ставь только эти виды, первый в строке — по умолчанию для роли. Роль пиши в `cuts[].role`. Другой вид — только если так просил автор или `taste.md`.", "");
  for (const role of ["jump", "turn", "accent"]) lines.push(`- \`${role}\` — ${ROLE_TEXT[role]}: ${palette[role].length ? palette[role].map((kind) => `\`${kind}\``).join(", ") : "в этом пакете не ставится"}.`);
  lines.push(`- Акцентных переходов на ролик — не больше ${palette.accentMax}.`, "");
  return lines;
}

function looksMarkdown(pack) {
  const looks = Object.entries(pack?.looks ?? {});
  if (!looks.length) return [];
  return [
    "## Стили пакета",
    "",
    "Стиль задаёт цвета и шрифты всей графики. Выбери один на ролик по теме и брифу и запиши в `graphics.json → look`. Без `look` действует стиль по умолчанию. Если автор назвал стиль или он есть в `taste.md`, бери его.",
    "",
    ...looks.map(([id, look]) => `- \`${id}\`${id === pack.defaultLook ? " (по умолчанию)" : ""} — ${look.name}${look.description ? `: ${look.description}` : ""}. Фон ${look.theme.background ?? "—"}, акцент ${look.theme.accent ?? "—"}, заголовки ${look.theme.displayFont ?? "—"}.`),
    "",
  ];
}

/**
 * engines.md: which clip engines the agent may use here, and their skills
 * where Claude Code (.claude/skills) and Codex (.agents/skills) find them.
 */
async function writeEngineContext(dir) {
  const engines = enginesSnapshot().engines.filter((e) => e.enabled);
  const lines = ["# Движки клипов", ""];
  if (!engines.length) {
    lines.push("В этом Cutroom движки клипов выключены: вся графика — в `graphics.json` и своих компонентах Remotion.");
    await writeFile(path.join(dir, "engines.md"), `${lines.join("\n")}\n`);
    return;
  }
  lines.push("Полноэкранную сцену с настоящей анимацией можно собрать отдельным клипом на другом движке и поставить в ролик видеовставкой. Как и когда — `guide/clips.md`.", "");
  for (const engine of engines) {
    if (engine.id === "hyperframes") lines.push(`- **hyperframes** — HyperFrames ${engine.version} (${engine.license}): HTML, CSS и GSAP, каталог готовых блоков, прозрачный фон для графики поверх автора. Навыки: \`hyperframes\`, \`hyperframes-cli\`, \`hyperframes-registry\` (\`.claude/skills/\`).`);
    if (engine.id === "onetake") lines.push(`- **onetake** — ${engine.edition === "pro" ? "onetake Pro" : "onetake, бесплатная версия"} (${engine.edition === "pro" ? "коммерческая лицензия" : engine.license}): моушен-фильм из одной композиции, библиотека движений, перенос между битами, проверка ритма. Навык \`onetake\` (\`.claude/skills/onetake/\`), программы — \`$ONETAKE/scripts/\` через \`cutroom clip run\`.${engine.edition === "pro" ? "" : " Условия бесплатной версии автор принял в настройках, использовать её можно."}`);
  }
  await writeFile(path.join(dir, "engines.md"), `${lines.join("\n")}\n`);
  const links = engines.flatMap((engine) => engine.id === "hyperframes"
    ? ["hyperframes", "hyperframes-cli", "hyperframes-registry"].map((name) => [name, path.join(HYPERFRAMES.skills, name)])
    : [["onetake", engineGuide("onetake")]]);
  for (const root of [".claude/skills", ".agents/skills"]) {
    await mkdir(path.join(dir, root), { recursive: true });
    for (const [name, target] of links) {
      if (!(await exists(target))) continue;
      await rm(path.join(dir, root, name), { recursive: true, force: true });
      await symlink(target, path.join(dir, root, name));
    }
  }
}

/** The pack's ready pictures, by group, for the agent. */
function generatedMarkdown() {
  const images = imagesSnapshot();
  if (!images.available) return ["## Если нужной картинки нет", "", "Генерация картинок в этом Cutroom недоступна: бери иллюстрации пакета, интерфейс из набора или материалы автора.", ""];
  return ["## Если нужной картинки нет", "", `Можно сгенерировать: \`cutroom image new <имя> --prompt "…"\` — до ${images.limit} картинок на ролик, в стиле пакета. Сначала ищи здесь; когда и как генерировать — \`guide/images.md\`.`, ""];
}

function illustrationsMarkdown(pack) {
  const items = pack?.illustrations ?? [];
  if (!items.length) return ["# Иллюстрации", "", "В пакете вкуса нет готовых иллюстраций.", "", ...generatedMarkdown()].join("\n");
  const lines = ["# Иллюстрации пакета", "", `${pack.illustrationsInfo?.style ? `${pack.illustrationsInfo.style}. ` : ""}Ставь их встроенным элементом \`sticker\` (\`props.id\`) или в своём компоненте: \`<Illustration id="…" size={…} />\` из модуля \`cutroom\`. Посмотреть картинки: \`cutroom gfx illustrations\` или файлы в \`pack/\`.`, ""];
  for (const group of [...new Set(items.map((i) => i.group ?? "прочее"))]) {
    lines.push(`## ${group}`, "");
    for (const item of items.filter((i) => (i.group ?? "прочее") === group)) lines.push(`- \`${item.id}\` — ${item.description}`);
    lines.push("");
  }
  if (pack.illustrationsInfo?.license) lines.push(`Лицензия: ${pack.illustrationsInfo.license}.`, "");
  lines.push(...generatedMarkdown());
  return lines.join("\n");
}

/**
 * The agent ran into its subscription's usage limit. The worker pauses the job
 * instead of failing it; `resume` is what runEditJob needs to continue: the
 * version folder, the agent's session and where in its attempts it was.
 */
export class LimitPause extends Error {
  constructor(message, resume) {
    super(message);
    this.name = "LimitPause";
    this.resume = resume;
  }
}

/** What the agent is told when its session continues after the limit reset. */
const RESUME_PROMPT = "Лимит подписки обновился. Продолжи работу с того места, где остановился: задача та же (request.json), файлы в папке — твои, переделывать готовое не нужно.";

// The files an agent writes as its answer; see the folder layout at the top.
const ANSWER_FILES = ["decisions.json", "overrides.json", "graphics.json", "scenes.json", "reply.md", "visual.json"];

/** Whether the agent wrote any answer file at or after `since` (ms). */
async function answerWrittenSince(dir, since) {
  const custom = await readdir(path.join(dir, "custom")).catch(() => []);
  for (const file of [...ANSWER_FILES, ...custom.map((name) => path.join("custom", name))]) {
    const info = await stat(path.join(dir, file)).catch(() => null);
    if (info && info.mtimeMs >= since) return true;
  }
  return false;
}

function scopedPrompt(scope) {
  return scope ? "Прочитай visual-context.md один раз. В нём всё для визуальной правки. Сразу запиши visual.json с полем reply, проверка и reply.md за worker. Не ищи дополнительные файлы без необходимости." : null;
}

async function writeAgentContext(video, dir, { packet, media, sounds, silences, settings, wordCuts, faces, pack, sourcePath, previous, comments, agent, dictionary, materials, reference }) {
  const scoped = previous?.mode === "visual";
  const first = !previous && agent !== "none";
  let instructions = await readFile(path.join(config.paths.instructions, scoped ? "visual.md" : first ? "first-edit.md" : "AGENTS.md"), "utf8");
  if (reference && !scoped) instructions += "\nДля этого монтажа дополнительно разрешено и необходимо писать reference-style.json. Сверяйся с приложенным образцом и заданием даже при исправлении ошибок. Сохрани его динамику и композицию при соблюдении правок автора. Файлы reference/ только для чтения.\n";
  await writeFile(path.join(dir, "AGENTS.md"), instructions);
  await writeFile(path.join(dir, "CLAUDE.md"), instructions);
  const profile = await readText(path.join(config.paths.taste, "profile.md")) || "Профиль вкуса пока пуст.\n";
  const learning = { video, media, pack, packet, comments, profile, reference, revision: !first };
  // Only fresh full edits can reuse movements. Revisions keep the user's feedback
  // without suggesting a replacement for the existing animation.
  const learned = agent !== "none" && !scoped ? await learnedLibrary(learning) : null;
  const library = first ? await withLearnedMotions(learned, learning) : learned;
  const recipes = library?.templates.length ? "\nШаблоны этих действий в recipes.json. Заполни все поля в фигурных скобках материалом этого ролика, задай свои id, start и end.\n" : "";
  if (recipes) await writeJson(path.join(dir, "recipes.json"), library.templates);
  await writeFile(path.join(dir, "taste.md"), profile + (library?.text ?? "") + recipes);
  await writeJson(path.join(dir, "review.json"), packet);
  await writeFile(path.join(dir, "transcript.md"), transcriptMarkdown(packet, sounds, silences, settings, wordCuts));
  if (faces) await writeJson(path.join(dir, "faces.json"), faces);
  await writeFile(path.join(dir, "layout.md"), layoutMarkdown(media, faces, pack));
  await writeFile(path.join(dir, "illustrations.md"), illustrationsMarkdown(pack));
  await writeEngineContext(dir);
  // Reference guides the agent opens when it needs them: guide/motion.md, guide/kit.md…
  const guides = (await readdir(path.join(config.paths.instructions, "guide")).catch(() => [])).filter((name) => name.endsWith(".md"));
  if (guides.length) {
    await mkdir(path.join(dir, "guide"), { recursive: true });
    if (first) await copyFile(path.join(config.paths.instructions, "AGENTS.md"), path.join(dir, "guide", "editor.md"));
    for (const name of guides) await copyFile(path.join(config.paths.instructions, "guide", name), path.join(dir, "guide", name));
  }
  await writeFile(path.join(dir, "dictionary.md"), dictionaryMarkdown(dictionary.entries, dictionary.applied, dictionary.prompt));
  await writeFile(path.join(dir, "media.md"), mediaMarkdown(materials));
  await writeJson(path.join(dir, "request.json"), {
    video: { id: video.id, title: video.title },
    brief: scoped ? undefined : video.brief,
    comments,
    source: { path: sourcePath, durationSeconds: media.duration, width: media.width, height: media.height, frameRate: media.frameRate },
    previousVersion: previous,
    reference,
    assets: materials.assets.map(({ name, kind, duration, width, height }) => ({ file: `assets/${name}`, kind, duration, width, height })),
    defaultMusic: materials.defaultMusic ? `library/music/${materials.defaultMusic}` : null,
    agent,
    pack: pack ? { id: pack.id, name: pack.name, version: pack.version, instructions: "pack/instructions/README.md" } : null,
    output: scoped ? {plan:"visual.json",reply:"reply.md"} : {
      decisions: "decisions.json",
      overrides: "overrides.json",
      scenes: "scenes.json",
      scenesFormat: SCENES_FORMAT,
      graphics: "graphics.json",
      reply: "reply.md",
      dictionary: "dictionary.json",
      remember: "remember.json",
      critique: "critique.md",
      referenceStyle: reference ? STYLE_FILE : undefined,
    },
    decisionsTemplate: scoped ? undefined : { format: DECISIONS_FORMAT, review: "review.json", keep: [], remove: [], cut: [], notes: "" },
  });
}

async function previousVersion(video) {
  if (!video.latest_version) return null;
  const dir = path.join(videoDir(video.id), "versions", versionName(video.latest_version));
  const load = async (name) => (await exists(path.join(dir, name)) ? readJson(path.join(dir, name)) : null);
  return {
    number: video.latest_version,
    scenesFormat: (await load("scenes.json"))?.format ?? null,
    decisions: await load("decisions.json"),
    overrides: await load("overrides.json"),
    graphics: await load("graphics.json"),
    reply: await readText(path.join(dir, "reply.md")),
  };
}

/** The previous version's answer is this version's starting point; the agent changes only what is asked. */
async function inheritPrevious(video, dir, scoped = false) {
  if (!video.latest_version) return;
  const from = path.join(videoDir(video.id), "versions", versionName(video.latest_version));
  for (const name of ["decisions.json", "overrides.json", "graphics.json", "scenes.json"]) {
    if (await exists(path.join(from, name))) await copyFile(path.join(from, name), path.join(dir, name));
  }
  // Volumes of a version made before loudness settings were linear; here they would be multipliers.
  const legacy = !(await readJson(path.join(from, "context.json")).catch(() => ({}))).sound;
  const graphics = legacy ? await readJson(path.join(dir, "graphics.json")).catch(() => null) : null;
  if (Array.isArray(graphics?.audio)) {
    graphics.audio = graphics.audio.map(({ volume, pauseVolume, ...rest }) => rest);
    await writeJson(path.join(dir, "graphics.json"), graphics);
  }
  if (await exists(path.join(from, "custom"))) await cp(path.join(from, "custom"), path.join(dir, "custom"), { recursive: true });
  // Clips on other engines: their projects and renders, so graphics.json still finds them.
  if (await exists(path.join(from, "clips"))) await cp(path.join(from, "clips"), path.join(dir, "clips"), { recursive: true });
  // Generated pictures and their record: the limit counts per video, not per version.
  if (await exists(path.join(from, "images"))) await cp(path.join(from, "images"), path.join(dir, "images"), { recursive: true, filter: (file) => !path.basename(file).startsWith(".work-") });
  // Files the previous graphics used stay available even if removed from the library since.
  // Hard links: nothing writes into media/ in place (freezeMedia replaces a file), and a
  // copy here doubled every video and picture of the edit with each new version.
  if (!scoped && await exists(path.join(from, "media"))) await linkTree(path.join(from, "media"), path.join(dir, "media"));
}

/** Copies a folder as hard links to the same files; copies a file where a link fails. */
export async function linkTree(from, to) {
  await mkdir(to, { recursive: true });
  for (const entry of await readdir(from, { withFileTypes: true })) {
    const source = path.join(from, entry.name);
    const target = path.join(to, entry.name);
    if (entry.isDirectory()) await linkTree(source, target);
    else if (entry.isFile()) {
      await rm(target, { force: true });
      try { await link(source, target); } catch { await copyFile(source, target); }
    } else await cp(source, target, { verbatimSymlinks: true });
  }
}

/** Library and this video's materials, as the agent sees them in media.md. */
async function materialsFor(videoId) {
  const library = await listLibrary();
  const defaultMusic = getSetting("defaultMusic", null);
  return { library, assets: await listAssets(videoId), defaultMusic: library.music.some((f) => f.name === defaultMusic) ? defaultMusic : null };
}

/** Everything the worker checks before building: decisions, overrides, graphics. */
async function validateVersion(dir, packet, duration) {
  const answer = await readAnswer(dir, packet, duration);
  const raw = await readGraphics(dir);
  if (raw) validateGraphics(raw, { duration, custom: await customComponents(dir), pack: await versionPack(dir), media: { videoId: await versionVideoId(dir), versionDir: dir } });
  return answer;
}

/**
 * The author's comments sent with version `number`, as the agent reads them in
 * request.json: the moment or stretch they point at and the files they attach.
 */
export async function commentsFor(videoId, number) {
  const rows = db.prepare("SELECT * FROM messages WHERE video_id = ? AND role = 'user' AND version = ? ORDER BY id").all(videoId, number);
  const timelines = new Map();
  const timelineOf = async (ref) => {
    if (!timelines.has(ref)) timelines.set(ref, await versionTimeline(videoId, ref).catch(() => null));
    return timelines.get(ref);
  };
  const comments = [];
  for (const row of rows) {
    const comment = { body: row.body, createdAt: row.created_at };
    if (row.at_seconds != null) {
      comment.at = { version: versionName(row.ref_version), programSeconds: row.at_seconds, sourceSeconds: row.source_seconds };
      if (row.end_seconds != null) {
        comment.at.programEndSeconds = row.end_seconds;
        comment.at.sourceEndSeconds = row.source_end_seconds;
        // Cuts inside the stretch split it into several pieces of the source.
        const timeline = await timelineOf(row.ref_version);
        if (timeline) comment.at.sourceRanges = programRangeToSource(timeline.segments, row.at_seconds, row.end_seconds);
      }
      if (row.region) {
        comment.at.region = { ...JSON.parse(row.region), units: "fraction of preview frame", origin: "top left" };
      }
      comment.at.words = row.context;
    }
    const files = [];
    for (const name of messageAttachments(row)) {
      if (await exists(path.join(assetsDir(videoId), name))) files.push(`assets/${name}`);
    }
    if (files.length) comment.files = files;
    comments.push(comment);
  }
  return comments;
}

export async function runEditJob(job, { signal }) {
  const video = getVideo(job.video_id);
  if (!video) throw new Error("Ролик удалён.");
  const started = Date.now();
  // A job paused at the usage limit continues in its own folder, not in a new version.
  const resume = job.resume ? JSON.parse(job.resume) : null;
  const step = (name, message, percent = null) => updateJob(job.id, { step: message ? `${message}` : name, progress: percent });

  const sources = await listSources(video.id);
  if (!sources.length) throw new Error("Сначала загрузите исходник.");
  const sourcePath = path.join(videoDir(video.id), "sources", sources[0]);

  const number = resume?.version ?? (video.latest_version ?? 0) + 1;
  const name = versionName(number);
  const dir = path.join(videoDir(video.id), "versions", name);
  if (!resume) {
    // A render the agent's `cutroom cut` left running must not write into the folder being replaced.
    await stopCutRender(dir);
    await rm(dir, { recursive: true, force: true });
  }
  await mkdir(path.join(dir, "out"), { recursive: true });
  signal.addEventListener("abort", () => { stopCutRender(dir).catch(() => {}); }, { once: true });
  updateJob(job.id, { version: number });

  // A paused run keeps both its editor and the version's frozen reference.
  const agent = resume?.agent ?? getSetting("agent", "none");
  const snapshot = resume ? resume.reference : await snapshotReference(video.id, dir);
  if (snapshot && agent === "none") throw new Error("Для монтажа по референсу подключите Codex или Claude Code в настройках агента или удалите референс.");

  // Pending comments belong to this version's request from now on; ones left during a pause go to the next.
  if (!resume) db.prepare("UPDATE messages SET version = ? WHERE video_id = ? AND role = 'user' AND version IS NULL").run(number, video.id);
  const comments = await commentsFor(video.id, number);
  const scope = await visualScope(video, comments);
  const input = await prepareReferenceInput(dir, snapshot, {
    scoped: Boolean(scope), resume: Boolean(resume),
    previousDir: video.latest_version ? path.join(videoDir(video.id), "versions", versionName(video.latest_version)) : null,
  });
  const reference = input?.reference;

  const prepared = await prepareAnalysis(video.id, sourcePath, { signal, step, frozen: scope?.context });
  const { media, sounds, silences, faces, fingerprint, settings } = prepared;
  assertSameSource(prepared.packet, fingerprint, media.duration, "Кэш анализа");
  signal.throwIfAborted();
  // The author's dictionary, frozen into this version: later changes reach the next one.
  let entries = activeEntries(video.id);
  let { packet, applied } = packetWithDictionary(prepared.packet, entries);
  // Loudness settings, frozen like the dictionary: a final render later sounds like this preview.
  let context;
  if (scope) {
    context = scope.context;
    assertSameSource(prepared.packet, context.fingerprint, context.media.duration, "Визуальная правка");
    entries = context.dictionary ?? [];
    ({ packet, applied } = packetWithDictionary(prepared.packet, entries));
    if (!resume) await writeJson(path.join(dir, "context.json"), context);
  } else if (resume && await exists(path.join(dir, "context.json"))) {
    // Continuing: the version keeps what it was frozen with, and its folder as the agent left it.
    context = await readJson(path.join(dir, "context.json"));
    entries = context.dictionary ?? entries;
    ({ packet, applied } = packetWithDictionary(prepared.packet, entries));
  } else {
    context = { sourcePath, analysisDir: prepared.dir, settings, media, fingerprint, dictionary: entries, sound: { ...normalizeSound(getSetting("sound", {})), duck: MUSIC_DUCK }, wordCuts: wordCutsSettings() };
    await writeJson(path.join(dir, "context.json"), context);
  }

  let packInfo;
  if (resume) {
    const pack = await versionPack(dir);
    packInfo = pack ? { id: pack.id, name: pack.name, version: pack.version } : null;
  } else {
    const previous = scope?.brief ?? await previousVersion(video);
    await inheritPrevious(video, dir, Boolean(scope));
    if (scope) await seedVisual(scope, dir);
    else packInfo = await snapshotPack(await resolvePack(getSetting("pack", DEFAULT_PACK)), dir);
    const pack = await versionPack(dir);
    if (scope) packInfo = pack ? { id: pack.id, name: pack.name, version: pack.version } : null;
    const materials = await materialsFor(video.id);
    await writeAgentContext(video, dir, { packet, media, sounds, silences, settings, wordCuts: context.wordCuts, faces, pack, sourcePath, previous, comments, agent, materials, reference, dictionary: { entries, applied, prompt: whisperPrompt(entries) } });
    if (scope) await writeVisualContext(dir, scope.timeline);
  }

  let answer;
  let agentRun = null;
  let passedReview = null;
  const visualChecks = [];
  const fullChecks = [];
  if (agent === "none") {
    if (scope) throw new Error("Для /visual нужен монтажёр.");
    step("agent", "Агент не подключён: беру решения детектора");
    if (!(await exists(path.join(dir, "decisions.json")))) {
      await writeJson(path.join(dir, "decisions.json"), { format: DECISIONS_FORMAT, review: "review.json", keep: [], remove: [], cut: [], notes: "Решения детектора без агента." });
    }
    await writeFile(path.join(dir, "reply.md"), "Агент не подключён, поэтому это автоматическая черновая склейка: убраны паузы, повторные дубли и звуки без слов. Подключите Claude Code или Codex в настройках, чтобы монтаж учитывал пожелания, правки и графику.\n");
    answer = await validateVersion(dir, packet, media.duration);
  } else {
    const status = agentStatus();
    if (!status[agent]) throw new Error(`${AGENT_LABELS[agent]} не подключён. Откройте «Настройки → Агент» и войдите своей подпиской.`);
    const logPath = path.join(dir, "agent.log");
    // Both agents load AGENTS.md (CLAUDE.md) into their context themselves: asking
    // to read it made them cat 43 KB again, carried through every later call.
    const basePrompt = scopedPrompt(scope) ?? "Ты монтажёр в Cutroom. Твои инструкции из AGENTS.md уже загружены, не перечитывай этот файл. Выполни задачу из request.json. Работай только в текущей папке. Выполни cutroom gfx check --brief. Полный обзор кадров и проверку стыков выполняет worker после ответа. Не запускай сам review, не перечитывай листы. Заверши critique.md и reply.md.";
    // A resumed session knows the task; a run that never got one starts it as usual.
    let prompt = !resume ? basePrompt : resume.sessionId ? `${RESUME_PROMPT}\n\n${resume.prompt === basePrompt ? "" : resume.prompt}`.trim() : resume.prompt ?? basePrompt;
    const { model, effort } = normalizeAgentModels(getSetting("agentModels", {}))[agent];
    agentRun = { model: model || null, effort: effort || null, usedModel: null, usage: resume?.usage ?? null };
    // Files the agent wrote before the pause count as its answer too.
    const agentStarted = resume?.agentStarted ?? Date.now();
    // Only the run that continues after a pause resumes a session; later attempts start afresh as before.
    let session = resume?.sessionId ?? null;
    let decisionUsed = Boolean(resume?.decisionUsed);
    for (let attempt = resume?.attempt ?? 1; attempt <= 2; attempt++, session = null) {
      step("agent", session ? `${AGENT_LABELS[agent]} продолжает после лимита` : attempt === 1 ? `${AGENT_LABELS[agent]} изучает материал` : `${AGENT_LABELS[agent]} исправляет ответ`);
      const decide = async (prompt,image) => {
        decisionUsed = true;
        step("review","Проверяю спорные элементы графики");
        const startedAt = now();
        let check;
        try {
          check = await runDecision(agent,{prompt,model,logPath,signal,image});
        } catch (error) {
          signal.throwIfAborted();
          // A missing optional decision must never restart the editor.
          agentRun.decision = {status:"unavailable",error:error.message.slice(0,160)};
          return null;
        }
        recordRun({videoId:video.id,version:number,jobId:job.id,attempt,agent,model:check.model,
          effort:"low",usage:check.usage,exitCode:check.exitCode,startedAt,source:"visual-review"});
        const editorAttempts = agentRun.usage?.attempts;
        agentRun.usage = addUsage(agentRun.usage,check.usage);
        if (agentRun.usage && editorAttempts) agentRun.usage.attempts = editorAttempts;
        agentRun.decision = {usage:check.usage,exitCode:check.exitCode};
        signal.throwIfAborted();
        return check.exitCode===0 && !check.limit ? check.decision : null;
      };
      const runStarted = now();
      const run = (options) => runAgent(agent, {
        cwd: dir, logPath, signal, model, effort, managedReview: !scope, ...options,
        ...(input && (!options.resume || !resume?.usage?.outputTokens) && {
          imageFile: input.imageFile,
          prompt: options.prompt + "\n\n" + (attempt === 1 ? input.prompt : input.correction),
        }),
        onActivity: (activity) => step("agent", `${AGENT_LABELS[agent]}: ${activity}`),
      });
      let result = await run({ prompt, resume: session });
      // A session the CLI no longer has (signed in again, its files gone): start the attempt afresh in the same folder.
      if (session && !result.limit && result.exitCode !== 0 && !(result.usage?.outputTokens > 0)) {
        session = null;
        if (resume && prompt.startsWith(RESUME_PROMPT)) prompt = input ? resume.prompt ?? basePrompt : basePrompt;
        result = await run({ prompt, resume: null });
      }
      const sessionId = result.sessionId ?? session;
      // Every attempt is paid for, whether or not its answer is used.
      recordRun({ videoId: video.id, version: number, jobId: job.id, attempt, agent, model: result.model, effort, usage: result.usage, exitCode: result.exitCode, startedAt: runStarted });
      agentRun.usage = addUsage(agentRun.usage, result.usage);
      signal.throwIfAborted();
      agentRun.usedModel = result.model ?? agentRun.usedModel;
      // Out of the subscription's limit: whatever is in the folder is the last version's
      // answer or half of a new one, and must not pass for this version. Pause, and
      // let the same session go on once the limit resets.
      if (result.limit) {
        const worked = (agentRun.usage?.outputTokens ?? 0) > 0;
        throw new LimitPause(limitMessage(AGENT_LABELS[agent], result.limit, { worked }), {
          version: number, agent, sessionId, attempt, prompt, agentStarted, decisionUsed, reference, usage: agentRun.usage, limit: result.limit,
        });
      }
      try {
        // A crash after the answer was written still leaves an answer. The last version's
        // files are copied in beforehand, so only what the agent wrote in this job counts.
        if (result.exitCode !== 0 && !(await answerWrittenSince(dir, agentStarted))) {
          throw new Error(`${AGENT_LABELS[agent]} завершился с кодом ${result.exitCode}. ${result.lastError}`.trim());
        }
        if (scope) {
          const review = decisionUsed ? undefined : decide;
          visualChecks.push({attempt,...await materializeVisual(scope,dir,{review})});
        }
        await assertVisual(scope, dir);
        answer = await validateVersion(dir, packet, media.duration);
        await ensureDirection(dir);
      } catch (error) {
        signal.throwIfAborted();
        if (attempt === 2 || /завершился с кодом/.test(error.message)) throw error;
        prompt = scope ? correction([error.message]) : `${basePrompt}\n\nПредыдущий ответ не прошёл проверку: ${error.message}\nИсправь файлы ответа и проверь склейку, план (cutroom scenes check для v3) и графику, если она есть.`;
        continue;
      }
      // Graphics: the core checks the layout itself; one more pass for the agent if it covers the face or captions.
      const reviewFirst = await readGraphics(dir);
      if (attempt === 1 && !reviewFirst) {
        const { problems } = await sceneCheck(dir, media.duration);
        if (reference && !scope) problems.push(...(await checkReferenceStyle(dir, reference)).problems);
        if (problems.length) {
          prompt = basePrompt + "\nИсправь карту сцен и проверку по задачам. " + problems.join("\n");
          continue;
        }
      }
      if (reviewFirst) {
        step("review", "Проверяю раскладку графики");
        const draft = await buildCut(dir, { signal, onProgress: (message, percent) => step("render", message, percent) });
        checkTimeline(scope, draft.timeline);
        const check = () => currentReview(dir, previewResolution(media), null, () =>
          reviewGraphics(dir, { duration: media.duration, size: previewResolution(media), onProgress: (message) => step("review", message) }));
        const audit = {attempt};
        let review;
        try {
          if (scope) review = await check();
          else {
            fullChecks.push(audit);
            const result = await autoReview(dir, draft.timeline, check,
              () => validateVersion(dir,packet,media.duration), signal);
            audit.repairs = result.actions;
            review = result.report;
          }
        } catch (error) {
          signal.throwIfAborted();
          if (scope || attempt === 2) throw error;
          audit.error = error.message.slice(0,600);
          prompt = "Исправь только ошибку рендера в этой версии. Не меняй склейку. Проверь gfx check и заверши ответ. " + audit.error;
          continue;
        }
        if (review.status !== "fail" && review.status !== "error") passedReview = review;
        const sceneProblems = (await sceneCheck(dir, media.duration)).problems;
        const slides = weakTransitions(review.transitions);
        const defects = [];
        if (!scope) {
          if (reference) {
            audit.reference = await checkReferenceStyle(dir, reference, { placed: await readJson(path.join(dir, "graphics.placed.json")) });
            defects.push(...audit.reference.problems);
          }
          const map = await readScenes(dir).catch(()=>null);
          audit.screen = await screenReview(dir,review,Array.isArray(map)?map:map?.scenes ?? [],
            decisionUsed ? undefined : decide,signal).catch(error=>{
              signal.throwIfAborted();
              return {status:"unavailable",error:error.message.slice(0,180)};
            });
          defects.push(...screenDefects(audit.screen));
          audit.defects = defects;
          audit.layout = review.status;
          audit.problems = [...sceneProblems,...slides];
          await writeJson(path.join(dir,"full-review.json"),fullChecks);
        }
        if (review.status === "fail" || sceneProblems.length || slides.length || defects.length) {
          const layout = review.status === "fail" ? review.overlays.filter((o) => o.status === "fail")
            .map((o) => `${o.id}: ${[...new Set(o.samples.flatMap((sample) => sample.problems))].join("; ")}`).join("\n") : "";
          if (scope) {
            prompt = correction([layout, ...sceneProblems, ...slides]);
            if (attempt === 2 || !prompt) throw new Error(prompt || "Не пройдена визуальная проверка");
            passedReview = null;
            continue;
          }
          // One bounded handoff. A failed second pass remains visible to
          // the author, without a third edit or another paid critic.
          if (attempt === 2) break;
          const overview = !video.latest_version ? await sceneOverview(dir, review, audit.screen, signal) : "";
          prompt = [
            overview ? "Точечная коррекция первого монтажа. Сохрани речь, склейку, музыку, стиль и все сцены без дефектов." :
              "Точечная коррекция готовой версии. Прочитай только указанные сцены и нужные фрагменты файлов. Остальные сцены, речь, склейку, музыку и стиль сохрани.",
            overview,
            ...defects, layout, ...sceneProblems, ...transitionFeedback(slides),
            "Исправь только подтверждённые дефекты. Сверь gfx check, обнови critique.md и reply.md. Не запускай review и не пересматривай все кадры. Worker проверит сам.",
          ].filter(Boolean).join("\n").slice(0,4500);
          passedReview = null; // Another attempt can change layout even for a text-only failure.
          continue;
        }
      }
      break;
    }
  }

  // Words the agent found: spelled by an author comment, they correct this version too.
  const proposals = await ingestProposals(dir, { videoId: video.id, version: number, comments });
  // Preferences the agent noticed: the author answers them in the chat.
  const remember = await ingestRemember(dir, { videoId: video.id, version: number }).catch(() => []);
  if (proposals.active.length) {
    entries = activeEntries(video.id);
    ({ packet, applied } = packetWithDictionary(prepared.packet, entries));
    await writeJson(path.join(dir, "context.json"), { ...context, dictionary: entries });
    answer = await validateVersion(dir, packet, media.duration);
  }

  // Freeze the library files and materials the graphics use into the version.
  let frozenMedia = [];
  let soundSummary = null;
  const soundNote = (audio) => {
    const music = audio.filter((a) => a.type === "music");
    const sfx = audio.filter((a) => a.type === "sfx");
    return music.length || sfx.length ? [music.length ? `музыка ${music.map((m) => path.basename(m.file, path.extname(m.file))).join(", ")}` : null, sfx.length ? `эффектов ${sfx.length}` : null].filter(Boolean).join(", ") : null;
  };
  const finalGraphics = await readGraphics(dir);
  if (finalGraphics) {
    const checked = validateGraphics(finalGraphics, { duration: media.duration, custom: await customComponents(dir), pack: await versionPack(dir), media: { videoId: video.id, versionDir: dir } });
    const refs = graphicsMediaRefs(checked);
    // Existing frozen media must not be refreshed from a changed library.
    const preserved = new Set();
    if (scope) for (const ref of graphicsMediaRefs(scope.graphics)) {
      if (await exists(path.join(dir, "media", ref))) preserved.add(ref);
    }
    frozenMedia = [...refs.filter(r => preserved.has(r)), ...await freezeMedia(dir, refs.filter(r => !preserved.has(r)), video.id)];
  }

  const cut = await buildCut(dir, { signal, onProgress: (message, percent) => step("render", message, percent) });
  const { plan, analysis, timeline } = cut;
  checkTimeline(scope, timeline);
  const previewSize = previewResolution(media);
  let graphicsResult = null;
  const previewGraphics = await readGraphics(dir);
  if (previewGraphics) {
    step("graphics", "Рендер графики", 0);
    // Transitions on the joins: the preview, like the final, is drawn from pieces.
    const split = wantsPieces(previewGraphics)
      ? await renderSplit(dir, "preview", { sourcePath: cut.version.sourcePath, picture: await previewSource(cut.version, { signal }), keeps: plan.keeps, media, size: previewSize, fast: true, signal, onProgress: ({ percent }) => step("graphics", `Куски видео · ${percent}%`, percent) })
      : null;
    try {
      graphicsResult = await renderGraphicsVideo(dir, {
        baseVideo: split?.baseVideo ?? cut.cutPath,
        outPath: path.join(dir, "out", "preview.mp4"),
        size: { width: previewSize.width, height: previewSize.height },
        duration: media.duration,
        signal,
        onProgress: (message, percent) => step("graphics", percent == null ? message : `${message} · ${percent}%`, percent),
      });
    } finally {
      await split?.remove();
    }
  } else {
    await copyFile(cut.cutPath, path.join(dir, "out", "preview.mp4"));
  }
  const sound = await master(path.join(dir, "out", "preview.mp4"), context.sound, cut.voiceLufs, { signal, step: (message) => step("sound", message) });
  await ensureWaveform(video.id, number).catch(() => {});
  const sourceResolution = { width: media.width, height: media.height, choice: "source" };
  const report = createReport(analysis, plan, { exportFormat: "mp4", projectResolution: sourceResolution });
  await writeJson(path.join(dir, "out", "report.json"), report);

  const placed = graphicsResult ? await readJson(path.join(dir, "graphics.placed.json")) : null;
  const referenceCheck = reference && !scope ? await checkReferenceStyle(dir, reference, { placed }) : undefined;
  const sceneResult = (graphicsResult || await exists(path.join(dir, "scenes.json"))) ? await sceneCheck(dir, media.duration) : null;
  // What actually sounds after the cut (an effect on a cut moment is dropped with a warning).
  if (placed?.audio) soundSummary = soundNote(placed.audio);
  await writeJson(path.join(dir, "edit.json"), {
    format: EDIT_FORMAT,
    version: number,
    createdAt: now(),
    source: { file: `sources/${sources[0]}`, durationSeconds: media.duration, frameRate: media.frameRate, width: media.width, height: media.height, ...fingerprint },
    analysis: { dir: path.relative(videoDir(video.id), prepared.dir), settings, whisperModel: prepared.asr.model, whisperPrompt: prepared.asr.prompt ?? null },
    dictionary: { entries: entries.length, applied },
    cut: {
      decisions: answer.decisions,
      overrides: answer.overrides,
      // Added by the rules in src/word-cuts.js, before the agent's overrides.
      wordCuts: cut.wordCuts ? { gags: cut.wordCuts.gags, fillers: cut.wordCuts.fillers } : null,
      keeps: plan.keeps,
      removals: plan.removals.map(({ startFrame, endFrame, reason }) => ({ startFrame, endFrame, reason: reason ?? null })),
    },
    pack: packInfo,
    graphics: graphicsResult ? { file: "graphics.json", custom: await customComponents(dir), overlays: placed.overlays.length, audio: placed.audio?.length ?? 0, media: frozenMedia, warnings: placed.warnings } : null,
    sound,
    scenes: sceneResult ? { count: sceneResult.scenes.length, problems: sceneResult.problems } : null,
    output: { durationSeconds: timeline.duration, removedSeconds: media.duration - timeline.duration },
  });
  // The author sees whether the graphics clear the face and captions; reuse the agent-loop check if nothing changed since.
  let layoutReview = null;
  if (graphicsResult) {
    layoutReview = await currentReview(dir, previewSize, passedReview, () => {
      step("review", "Проверяю раскладку графики");
      return reviewGraphics(dir, { duration: media.duration, size: previewSize, onProgress: (message) => step("review", message) });
    }).catch(error => ({ status: "error", checkedAt: null, error: error.message }));
  }
  // Observation is opt-in and deliberately outside both correction attempts.
  const semanticReview = !scope && graphicsResult && agentRun ? await observePreview({
    mode:process.env.CUTROOM_SEMANTIC_REVIEW, dir, agent, model:agentRun.model, signal,
    decide:async (provider, options) => {
      const startedAt = now();
      const check = await runDecision(provider,options);
      recordRun({videoId:video.id,version:number,jobId:job.id,agent:provider,model:check.model,
        effort:"low",usage:check.usage,exitCode:check.exitCode,startedAt,source:"semantic-review"});
      const attempts = agentRun.usage?.attempts;
      agentRun.usage = addUsage(agentRun.usage,check.usage);
      if (agentRun.usage && attempts) agentRun.usage.attempts = attempts;
      return check;
    }
  }) : undefined;
  await writeJson(path.join(dir, "build.json"), {
    agent,
    agentRun,
    semanticReview,
    fullChecks: fullChecks.length ? fullChecks : undefined,
    referenceCheck,
    visualChecks: scope ? visualChecks : undefined,
    visualScenes: scope ? [...scope.targets] : undefined,
    stageUsage: agentRun ? await stageUsage(path.join(dir, "agent.log")).catch(() => null) : null,
    pack: packInfo,
    layoutReview: layoutReview ? { status: layoutReview.status, checkedAt: layoutReview.checkedAt, key: layoutReview.key, error: layoutReview.error } : null,
    analysisReused: prepared.reused,
    asr: prepared.asr,
    dictionary: { applied, proposed: proposals.proposed.map((e) => e.id), activated: proposals.active.map((e) => e.id), errors: proposals.errors },
    startedAt: new Date(started).toISOString(),
    finishedAt: now(),
    seconds: Math.round((Date.now() - started) / 1000),
    preview: { path: "out/preview.mp4", ...previewSize, graphics: Boolean(graphicsResult) },
    sound,
  });

  const sceneNote = sceneResult?.problems.length ? `\nКарта сцен: осталось замечаний ${sceneResult.problems.length} — ${sceneResult.problems.slice(0, 3).join("; ")}${sceneResult.problems.length > 3 ? "…" : ""}` : "";
  const loudness = sound?.voiceLufs != null ? ` Громкость: голос ${fmtDb(sound.voiceLufs)} → ${fmtDb(sound.outputLufs ?? sound.settings.targetLufs)} LUFS.` : "";
  const spent = agentRun?.usage ? ` Агент: ${usageLine(agentRun.usage)}.` : "";
  const extras = `${graphicsResult ? ` Графика: ${graphicsResult.overlays} элементов.` : ""}${soundSummary ? ` Звук: ${soundSummary}.` : ""}${loudness}${spent}`;
  const warnings = placed?.warnings?.length ? `\nПроверка монтажа: ${placed.warnings.join("; ")}` : "";
  const layoutIssues = layoutReview?.overlays?.filter((o) => o.status !== "pass") ?? [];
  const transitionIssues = weakTransitions(layoutReview?.transitions);
  const layoutNote = layoutReview?.status === "error" ? "\nНе удалось проверить итоговую раскладку: " + layoutReview.error : layoutIssues.length
    ? `\nПроверка раскладки: ${layoutIssues.map((o) => `${o.id} — ${[...new Set(o.samples.flatMap((sample) => sample.problems))].join("; ")}`).join("; ")}`
    : "";
  const words = (count) => `${count} ${count % 10 === 1 && count % 100 !== 11 ? "раз" : [2, 3, 4].includes(count % 10) && ![12, 13, 14].includes(count % 100) ? "раза" : "раз"}`;
  const dictionaryNote = [
    applied.length ? `\nСловарь: ${applied.map((item) => `«${item.from}» → «${item.to}» ${words(item.count)}`).join(", ")}.` : "",
    proposals.active.length ? `\nВ словарь по вашей правке: ${proposals.active.map((e) => `«${e.from}» → «${e.to}»`).join(", ")}.` : "",
    proposals.proposed.length ? `\nАгент предлагает в словарь: ${proposals.proposed.map((e) => `«${e.from}» → «${e.to}»`).join(", ")}. Ответьте ниже.` : "",
    remember.length ? `\nАгент предлагает запомнить в профиле вкуса: ${remember.length}. Ответьте ниже.` : "",
  ].join("");
  const lastScreen = fullChecks.at(-1)?.screen;
  const screenNote = !lastScreen ? "" : [
    ...(lastScreen.decisions ?? []).filter(d=>d.code!=="pass").map(d=>d.id+" — "+d.reason),
    ...(["unavailable","unresolved","deferred"].includes(lastScreen.status) ? ["часть кадров требует ручной проверки"] : []),
    ...(lastScreen.flagged?.length > 3 ? ["за лимитом проверки: "+lastScreen.flagged.slice(3).map(f=>f.id).join(", ")] : []),
  ].join(", ");
  const summary = `Версия ${name}: ${timeline.duration.toFixed(1)} с из ${media.duration.toFixed(1)} с, вырезано ${Math.max(0, media.duration - timeline.duration).toFixed(1)} с. Распознавание: ${prepared.asr.model}.${extras}${packInfo ? ` Пакет: ${packInfo.name}.` : ""}${warnings}${layoutNote}${transitionIssues.length ? "\n" + transitionIssues.join("\n") : ""}${sceneNote}${dictionaryNote}`;
  addMessage(video.id, "agent", answer.reply || "Готово.", number);
  const referenceNote = referenceCheck?.problems.length ? "\nСверить с референсом: " + referenceCheck.problems.slice(0, 3).join(" ") : "";
  addMessage(video.id, "system", summary + (screenNote ? "\nПроверить при просмотре: "+screenNote : "") + referenceNote, number);
  updateVideo(video.id, { stage: "review", latest_version: number });
}

/** The scene map check on the version's validated graphics; never throws. */
async function sceneCheck(dir, duration) {
  try {
    const raw = await readGraphics(dir);
    if (!raw && (await readScenes(dir))?.format !== SCENES_FORMAT) return { problems: [], scenes: [] };
    const graphics = !raw ? { overlays: [] } : validateGraphics(raw, { duration, custom: await customComponents(dir), pack: await versionPack(dir), media: { videoId: await versionVideoId(dir), versionDir: dir } });
    const result = await checkScenes(dir, graphics);
    return { ...result, problems: [...result.problems, ...(await critiqueProblems(dir, result.scenes.length, result.scenes))] };
  } catch (error) {
    return { problems: [error.message], scenes: [] };
  }
}

/** "$1,31 по ценам API, 1,5 млн токенов, попыток 2". */
function usageLine(usage) {
  const tokens = (usage.inputTokens ?? 0) + (usage.cacheWriteTokens ?? 0) + (usage.cacheReadTokens ?? 0) + (usage.outputTokens ?? 0);
  const amount = tokens >= 1e6 ? `${(tokens / 1e6).toFixed(1).replace(".", ",")} млн` : `${Math.round(tokens / 1000)} тыс.`;
  const cost = usage.costUsd != null ? `$${usage.costUsd.toFixed(2).replace(".", ",")} по ценам API, ` : "";
  return `${cost}${amount} токенов${usage.attempts > 1 ? `, попыток ${usage.attempts}` : ""}`;
}

/** Sum of two runs' usage; the cost stays null when a run had none (Codex). */
function addUsage(a, b) {
  if (!b) return a;
  if (!a) return { ...b, attempts: 1 };
  const sum = (key) => (a[key] ?? 0) + (b[key] ?? 0);
  return {
    inputTokens: sum("inputTokens"), cacheWriteTokens: sum("cacheWriteTokens"), cacheReadTokens: sum("cacheReadTokens"),
    outputTokens: sum("outputTokens"), thinkingTokens: sum("thinkingTokens"),
    costUsd: a.costUsd == null || b.costUsd == null ? null : a.costUsd + b.costUsd,
    costBasis: a.costBasis ?? b.costBasis, apiMs: sum("apiMs"), models: [...new Set([...(a.models ?? []), ...(b.models ?? [])])], attempts: (a.attempts ?? 1) + 1,
  };
}

const fmtDb = (value) => value.toFixed(1).replace("-", "−").replace(".", ",");

/**
 * Brings a rendered file's voice to the author's target and limits peaks.
 * Versions without frozen sound settings, or a recording without a
 * measurable voice, are left as rendered.
 */
async function master(file, settings, voiceLufs, { signal, step = () => {} }) {
  if (!settings) return null;
  if (voiceLufs == null) return { settings, voiceLufs: null, gainDb: 0, outputLufs: null };
  step("Выравниваю громкость");
  const gainDb = masterGainDb(voiceLufs, settings);
  await masterAudio(file, { gainDb, signal });
  const output = await measureLoudness(file, { signal });
  return { settings, voiceLufs, gainDb, outputLufs: output?.lufs ?? null, outputPeak: output?.peak ?? null };
}

/**
 * graphics.json asks for transitions on the author's joins: the video then goes as pieces with handles.
 * A punch is no transition: the joined video takes it.
 */
const wantsPieces = (graphics) => (graphics?.cuts ?? []).some((cut) => cut?.kind !== "punch");

/**
 * The author's video as pieces with handles plus the joined voice, under
 * out/.<name>-pieces and out/.<name>-voice.m4a: what renderGraphicsVideo takes
 * as `baseVideo`. `fast` is the preview's x264 preset, `picture` the recording's small copy to read it from. remove() deletes both.
 */
async function renderSplit(dir, name, { sourcePath, picture = null, keeps, media, size, fast = false, signal, onProgress }) {
  const pieces = path.join(dir, "out", `.${name}-pieces`);
  const voice = path.join(dir, "out", `.${name}-voice.m4a`);
  await renderPieces(picture ?? sourcePath, pieces, { keeps, media, projectResolution: size, signal, onProgress, runCommand: fast ? previewRun : baseRun });
  await renderAudio(sourcePath, voice, { keeps: keepsToSeconds(keeps, media.frameRate), media, format: "m4a", processing: { preset: "off" }, signal });
  return { baseVideo: { pieces, voice }, remove: async () => { await rm(pieces, { recursive: true, force: true }); await unlink(voice).catch(() => {}); } };
}

/** Final render of an accepted version, from its edit.json: source resolution, or 1080p with graphics. */
export async function runFinalJob(job, { signal }) {
  const video = getVideo(job.video_id);
  const number = job.version ?? video.accepted_version ?? video.latest_version;
  const dir = path.join(videoDir(video.id), "versions", versionName(number));
  const edit = await readJson(path.join(dir, "edit.json"));
  const sourcePath = path.join(videoDir(video.id), edit.source.file);
  const media = await probeMedia(sourcePath, { signal });
  const progress = (message, percent = null) => updateJob(job.id, { step: percent == null ? message : `${message} · ${percent}%`, progress: percent });
  const keeps = keepsToSeconds(edit.cut.keeps, media.frameRate);
  const finalPath = path.join(dir, "out", "final.mp4");
  // Same settings and voice measurement as the preview, so the final sounds the same.
  const context = await readJson(path.join(dir, "context.json")).catch(() => ({}));
  const voiceLufs = (await readJson(path.join(dir, "out", "cut.json")).catch(() => ({}))).voiceLufs ?? null;
  const finalSound = () => master(finalPath, context.sound ?? null, voiceLufs, { signal, step: (message) => progress(`Рендер финала: ${message.toLowerCase()}`, null) });
  if (edit.graphics && await exists(path.join(dir, "graphics.json"))) {
    // Chromium draws graphics at 1080p; a 4K pass would take many times longer.
    const size = shortSideResolution(media, 1080);
    const basePath = path.join(dir, "out", ".final-base.mp4");
    let split = null;
    try {
      progress("Рендер финала: склейка", 0);
      if (wantsPieces(await readGraphics(dir).catch(() => null))) {
        split = await renderSplit(dir, "final", { sourcePath, keeps: edit.cut.keeps, media, size, signal, onProgress: ({ percent }) => progress("Рендер финала: куски", percent) });
      } else {
        await renderVideo(sourcePath, basePath, { keeps, media, projectResolution: size, signal, runCommand: readRecording(baseRun), onProgress: ({ percent }) => progress("Рендер финала: склейка", percent) });
      }
      await renderGraphicsVideo(dir, { baseVideo: split?.baseVideo ?? basePath, outPath: finalPath, size: { width: size.width, height: size.height }, duration: media.duration, signal, onProgress: (message, percent) => progress(`Рендер финала: ${message.toLowerCase()}`, percent) });
    } finally {
      await unlink(basePath).catch(() => {});
      await split?.remove();
    }
    await finalSound();
    addMessage(video.id, "system", `Финал версии ${versionName(number)} с графикой готов: ${size.width}×${size.height}.`, number);
    return;
  }
  progress("Рендер финала", 0);
  await renderVideo(sourcePath, finalPath, { keeps, media, projectResolution: { width: media.width, height: media.height }, signal, runCommand: readRecording(), onProgress: ({ percent }) => progress("Рендер финала", percent) });
  await finalSound();
  addMessage(video.id, "system", `Финальный файл версии ${versionName(number)} готов в полном разрешении.`, number);
}
