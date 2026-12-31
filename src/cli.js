#!/usr/bin/env node
// `cutroom` — the editing agent's tools inside a version folder.
import { execFile } from "node:child_process";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { buildCut, ensureCutPieces, ensureCutVideo, exists, loadVersion, readJson, runRenderer, startCutRender } from "./cut.js";
import { referenceMotionHints } from "./reference-style.js";
import { libraryChoices } from "./library-choice.js";
import { speechSummary } from "./speech-edges.js";
import { makeMatteOverlay } from "./matte-overlay.js";
import { pictureOptions } from "./illustration-choice.js";
import { versionPack } from "./packs.js";
import { editorReviewLimit } from "./full-review.js";
import { inspectScene } from "./scene-review.js";
import { stageUsage } from "./stage-usage.js";
import { describeJoins } from "./timeline.js";
import { prepareGraphics, readGraphics, renderIllustrationsSheet, renderMovesSheet, renderStills, reviewGraphics, weakTransitions } from "./graphics.js";
import { checkDirection, ensureDirection } from "./direction.js";
import { checkScenes } from "./scenes.js";
import { checkClip, clipStills, listClips, newClip, refreshLook, renderClip, runInClip } from "./clips.js";
import { enabledEngines } from "./engines.js";
import { generateImage, imagesSnapshot, listImages, REDO_LIMIT } from "./images.js";

const HELP = `Инструменты монтажёра Cutroom. Запускать в папке версии.

  cutroom review --scene ID   текст, лицо, отступы, кадры сцены и двух соседей, изменения ошибок
  cutroom usage               расходы по попыткам и примерным этапам из agent.log\n  cutroom cut                 собрать склейку из decisions.json и overrides.json:
                              timeline.json сразу, видео out/cut.mp4 — в фоне;
                              печатает, что осталось
  cutroom frame <t> [t…]      кадры склейки без графики → frames/frame-<t>.jpg
  cutroom scenes check        проверить замысел по scenes.json и timeline.json до графики
  cutroom gfx check           проверить graphics.json и показать, где окажется графика
  cutroom gfx check --brief   сводка, все ошибки и предупреждения, код 2 при ошибках карты
  cutroom gfx still <t> [t…]  кадры с графикой → frames/gfx-<t>.png (на стыке — с переходом)
  cutroom gfx review          проверить раскладку каждого элемента: лицо, субтитры,
                              безопасная зона площадки → gfx-review.json, лист
                              элементов frames/review-sheet-1.jpg и лист сцен
                              frames/scenes-sheet-1.jpg (начало, середина, конец);
                              код 2 при ошибках
  cutroom gfx moves           лист библиотеки движений → frames/moves-sheet.jpg
  cutroom gfx illustrations --search <слова>  подобрать иллюстрации по смыслу без рендера
  cutroom gfx illustrations   листы иллюстраций пакета с id → frames/illustrations-*.jpg

  cutroom matte <начало> <конец>  ведущий без фона по секундам исходника (guide/matting.md)

Клипы на других движках (полноэкранная сцена отдельным видео, guide/clips.md):
  cutroom clip list                          клипы версии и включённые движки
  cutroom clip new <имя> --engine <движок> --duration <с>
                                             проект клипа в clips/<имя>/ под размер ролика
  cutroom clip check <имя>                   проверка композиции средствами движка
  cutroom clip look <имя>                    обновить look.css после смены стиля ролика
  cutroom clip still <имя> <с> [с…]          кадры клипа → clips/<имя>/stills/
  cutroom clip render <имя> [--alpha]        рендер → clips/<имя>.mp4 (.webm с прозрачностью)
  cutroom clip run <имя> -- <команда…>       команда движка в папке клипа

Картинки, которых нет в пакете (через Codex автора, guide/images.md):
  cutroom image list                         сгенерированные картинки версии и лимит
  cutroom image new <имя> --prompt "…" [--shape square|portrait|landscape]
                      [--background transparent|scene]
                                             картинка в стиле пакета → images/<имя>.png
  cutroom image new <имя> --again --prompt "…"   сгенерировать её заново

<t> — секунды склейки (что видит автор); s12.5 — секунды исходника.`;

const fmt = (s) => `${Math.floor(s / 60)}:${(s % 60).toFixed(1).padStart(4, "0")}`;

async function programTimes(dir, args) {
  if (!args.length) throw new Error("Укажите время: секунды склейки или s<секунды исходника>.");
  const timeline = await readJson(path.join(dir, "timeline.json"));
  return args.map((arg) => {
    if (arg.startsWith("s")) {
      const source = Number(arg.slice(1));
      const segment = timeline.segments.find((s) => source >= s.sourceStart && source <= s.sourceEnd);
      if (!segment) throw new Error(`${arg}: этот момент исходника вырезан.`);
      return segment.programStart + source - segment.sourceStart;
    }
    const t = Number(arg);
    if (!Number.isFinite(t) || t < 0 || t > timeline.duration) throw new Error(`${arg}: время вне склейки (0–${timeline.duration.toFixed(2)} с).`);
    return t;
  });
}

const progressLine = (message, percent) => (percent == null || percent % 25 === 0 ? process.stderr.write(`${message}\n`) : null);

async function needCut(dir) {
  if (!(await exists(path.join(dir, "timeline.json")))) throw new Error("Сначала соберите склейку: cutroom cut");
}

/** Frames need the cut video: wait for the background render or make it here. */
async function needCutVideo(dir) {
  await needCut(dir);
  await ensureCutVideo(dir, { onProgress: progressLine });
}

async function main([command, sub, ...rest]) {
  const dir = process.cwd();
  if (!command || command === "help" || command === "--help") return console.log(HELP);
  if (process.env.CUTROOM_MANAGED_REVIEW==="1") {
    const limit = await editorReviewLimit(dir,command,sub,rest);
    if (limit) return console.log(limit);
  }
  if (command === "usage") return console.log(JSON.stringify(await stageUsage(path.join(dir, "agent.log")), null, 2));
  if (command === "scenes" && sub === "check") {
    await needCut(dir);
    if (!(await exists(path.join(dir, "scenes.json")))) throw new Error("Нет scenes.json. См. guide/direction.md.");
    const plan = await readJson(path.join(dir, "scenes.json"));
    const { problems, warnings } = await checkDirection(dir, plan);
    for (const issue of problems) console.log("! " + issue);
    for (const warning of warnings) console.log("? " + warning);
    if (problems.length) process.exitCode = 2;
    else {
      console.log("Структура плана проверена. Сверь замысел каждой сцены с её задачей по guide/direction.md.");
      const suggestions = libraryChoices(plan);
      if (suggestions.length) console.log("Если уместно, готовые варианты. Именованные компоненты через type custom без файла TSX.\n" + suggestions.join("\n"));
    }
    return;
  }
  if (!(await exists(path.join(dir, "context.json")))) throw new Error("Здесь нет context.json: запускайте в папке версии.");
  if (command === "gfx" && sub === "illustrations" && rest[0] === "--search") {
    const speech = rest.slice(1).join(" ").trim();
    if (!speech) throw new Error("Укажи слова для поиска после --search.");
    const pack = await versionPack(dir);
    console.log(pictureOptions([{ id:"", edit:true, speech }],pack?.illustrations ?? [],false));
    return;
  }
  if ((command === "gfx" && ["check", "still", "review"].includes(sub)) ||
      (command === "clip" && ["render", "still"].includes(sub))) await ensureDirection(dir);
  const version = await loadVersion(dir);

  if (command === "matte") {
    await needCut(dir);
    if (!sub || rest.length !== 1 || !rest[0]) throw new Error("cutroom matte <начало> <конец> — секунды исходника.");
    const { renderMatte } = await import("./matte.js");
    const timeline = await readJson(path.join(dir, "timeline.json"));
    const result = await makeMatteOverlay(dir, version, timeline, Number(sub), Number(rest[0]), renderMatte);
    return console.log(JSON.stringify(result));
  }

  if (command === "review") {
    const [id] = rest;
    if (sub !== "--scene" || !id || rest.length !== 1) throw new Error("cutroom review --scene ID");
    await ensureDirection(dir);
    await needCutVideo(dir);
    const { width, height } = await readJson(path.join(dir, "out", "cut.json"));
    const size = { width, height };
    const result = await inspectScene(dir, id, size,
      (_base, expand) => reviewGraphics(dir, { duration: version.media.duration, size, sceneId: id, expand }),
      async report => {
        const check = await checkScenes(dir, await readGraphics(dir));
        const slides = weakTransitions(report.transitions).map(s => s.replaceAll("frames/review/", "frames/local/" + id + "/review/"));
        const relevant = s => !check.scenes.some(x => s.startsWith(x.id + ":")) ||
          report.scenes.some(x => s.startsWith(x.id + ":"));
        const issues = [...check.problems, ...slides, ...check.warnings.filter(relevant), ...report.camera.warnings];
        if (!report.faces) issues.push("Нет замера лица. Проверь кадры вручную.");
        for (const o of report.overlays) for (const s of o.samples) {
          for (const msg of s.problems) issues.push(o.id + " " + s.seconds.toFixed(2) + " " + s.status + " " + msg);
        }
        return { scenes: report.scenes.map(s => s.id), issues: [...new Set(issues)],
          images: [...(report.sceneSheets ?? []), ...report.overlays.flatMap(o => o.presenter?.sheets ?? [])],
          failed: Boolean(slides.length || check.problems.length || report.status === "fail") };
      });
    console.log(JSON.stringify(result, null, 2));
    if (result.failed) process.exitCode = 2;
    return;
  }

  if (command === "cut") {
    const result = await buildCut(dir, { render: false, onProgress: progressLine });
    const { timeline } = result;
    const removed = version.media.duration - timeline.duration;
    const video = await startCutRender(dir, result);
    console.log(`Склейка: ${timeline.duration.toFixed(2)} с из ${version.media.duration.toFixed(2)} с, вырезано ${removed.toFixed(2)} с, кусков ${timeline.segments.length}.`);
    const state = {
      fresh: "без изменений",
      started: "рендерится в фоне; cutroom frame, gfx still и gfx review дождутся его сами, проверять рендер не нужно",
      deferred: "соберут cutroom frame, gfx still и gfx review, когда понадобится",
      stopped: "не рендерится: монтаж отменён",
    }[video];
    const { wordCuts } = result;
    if (wordCuts?.gags.length || wordCuts?.fillers.length) {
      // What the rules of transcript.md → «Паузы-гэги», «Слова-паразиты» did on this cut; the agent's overrides win.
      for (const g of wordCuts.gags) console.log(`Пауза-гэг ${g.at.toFixed(2)} с (исходник): ${g.gap.toFixed(1)} → ${g.kept.toFixed(1)} с, ${g.why}.`);
      for (const f of wordCuts.fillers) console.log(`Слово-паразит «${f.word}» ${f.wordStart.toFixed(2)}–${f.wordEnd.toFixed(2)} с вырезано (${f.start.toFixed(2)}–${f.end.toFixed(2)}).`);
    }
    console.log(`Таймлайн: timeline.json. Видео out/cut.mp4: ${state}.\n`);
    // Text in short: the whole of it is in transcript.md, and every `cut` lands in the agent's context.
    const short = (text) => (text.length > 60 ? `${text.slice(0, 59)}…` : text);
    console.log("Что осталось (время склейки ← время исходника, текст — в transcript.md):");
    for (const unit of timeline.units) console.log(`  ${fmt(unit.programStart)}–${fmt(unit.programEnd)} ← ${unit.sourceStart.toFixed(2)}–${unit.sourceEnd.toFixed(2)}  ${unit.id}  ${short(unit.text)}`);
    console.log(speechSummary(timeline));
    const joins = describeJoins(timeline.segments, timeline.units);
    if (joins.length) {
      // What each join is, so the agent can decide its transition (graphics.json → cuts, at = a source second of the join).
      console.log("\nСтыки (время склейки, at для cuts — секунда исходника; роль — подсказка):");
      for (const j of joins) {
        const what = j.inside ? `внутри фразы ${j.inside}` : `между ${j.left ?? "началом"} и ${j.right ?? "концом"}${j.dropped ? `, выпало фраз: ${j.dropped}` : ""}`;
        console.log(`  ${fmt(j.programAt)}  at ${j.sourceEnd.toFixed(2)}  вырезано ${j.removed.toFixed(1)} с, ${what}${j.hint ? ` → ${j.hint}?` : ""}`);
      }
    }
    return;
  }

  // Internal: the background render `cutroom cut` starts.
  if (command === "cut-video") {
    await runRenderer(dir, { onProgress: progressLine });
    return;
  }

  if (command === "frame") {
    await needCutVideo(dir);
    const times = await programTimes(dir, [sub, ...rest].filter(Boolean));
    await mkdir(path.join(dir, "frames"), { recursive: true });
    for (const t of times) {
      const output = path.join("frames", `frame-${t.toFixed(2)}.jpg`);
      await promisify(execFile)("ffmpeg", ["-v", "error", "-y", "-ss", String(t), "-i", path.join("out", "cut.mp4"), "-frames:v", "1", "-q:v", "3", output]);
      console.log(output);
    }
    return;
  }

  if (command === "gfx" && sub === "check") {
    await needCut(dir);
    if (!(await readGraphics(dir))) throw new Error("Нет graphics.json.");
    const prepared = await prepareGraphics(dir, version.media.duration);
    console.log(`graphics.json в порядке: элементов ${prepared.overlays.length}, звуков ${prepared.audio.length}, субтитры ${prepared.graphics.captions ? `${prepared.graphics.captions.style}, ${prepared.graphics.captions.position}` : "нет"}. Пакет вкуса: ${prepared.pack ? `${prepared.pack.name} ${prepared.pack.version}` : "нет"}${prepared.graphics.look ? `, стиль ${prepared.graphics.look} (${prepared.pack.looks[prepared.graphics.look].name})` : ""}.`);
    const brief = rest.includes("--brief");
    if (!brief) {
      for (const o of prepared.overlays) console.log(`  ${o.id} ${o.type}${o.component ? `/${o.component}` : ""}: ${fmt(o.programStart)}–${fmt(o.programEnd)} склейки ← ${o.start}–${o.end} исходника  «${o.label}»`);
      for (const a of prepared.audio) {
        // The agent's multipliers as written; the linear levels come from the author's settings.
        const raw = prepared.graphics.audio.find((x) => x.id === a.id) ?? {};
        const where = a.type === "music" ? `${fmt(a.programStart)}–${fmt(a.programEnd)} склейки ← ${a.start}–${a.end} исходника, громкость ${raw.volume ?? 1}/${raw.pauseVolume ?? 1} от уровня автора (речь/пауза)` : `${fmt(a.programStart)} склейки ← ${a.at} исходника, громкость ${raw.volume ?? 1} от уровня автора`;
        console.log(`  ${a.id} ${a.type}: ${where}  ${a.file}`);
      }
      for (const j of prepared.joins) {
        if (j.kind !== "punch") { console.log(`  переход ${j.kind}${j.role ? ` (${j.role})` : ""}: стык ${fmt(j.programAt)} склейки ← ${j.at} исходника, ${j.seconds} с; кадр перехода — cutroom gfx still ${j.programAt.toFixed(2)}`); continue; }
        const close = prepared.framing.find((f) => f.piece === j.a + 1);
        console.log(`  punch: стык ${fmt(j.programAt)} склейки ← ${j.at} исходника, ${close ? `крупнее в ${close.scale} раза до ${fmt(close.end)}, центр ${close.x}, ${close.y}` : "обратно на общий план"}; кадр — cutroom gfx still ${(j.programAt + 0.1).toFixed(2)}`);
      }
    }
    for (const warning of prepared.warnings) console.log(`  ! ${warning}`);
    if (await exists(path.join(dir, "reference", "motion.json"))) {
      for (const hint of await referenceMotionHints(dir)) console.log("  ? " + hint);
    }
    // A clip shorter than its place in the cut ends early and leaves an empty frame.
    const clips = Object.fromEntries((await listClips(dir)).map((c) => [c.name, c]));
    for (const o of prepared.overlays.filter((x) => x.type === "video" && String(x.props.file).startsWith("clips/"))) {
      const clip = clips[path.basename(String(o.props.file)).replace(/\.(mp4|webm)$/, "")];
      const length = o.programEnd - o.programStart;
      if (clip && clip.duration + 0.05 < length - Number(o.props.from ?? 0)) console.log(`  ! ${o.id}: клип ${clip.name} идёт ${clip.duration} с, а место в склейке ${length.toFixed(2)} с — в конце будет пустой кадр. Удлини клип или сократи элемент.`);
    }
    const sceneReview = await checkScenes(dir, prepared.graphics);
    if (sceneReview.scenes.length) console.log(`\nКарта сцен: ${sceneReview.scenes.length}.`);
    if (sceneReview.problems.length) {
      if (brief) process.exitCode = 2;
      console.log("\nКарта сцен и текст на экране — исправь:");
      for (const problem of sceneReview.problems) console.log(`  ! ${problem}`);
    } else if (sceneReview.scenes.length) console.log("Текст на экране не повторяет речь.");
    if (sceneReview.warnings?.length) {
      console.log("\nПосмотри и реши:");
      for (const warning of sceneReview.warnings) console.log(`  ? ${warning}`);
    }
    return;
  }

  if (command === "clip") {
    const [name, ...args] = rest;
    const io = { out: process.stdout, err: process.stderr };
    const flag = (key) => { const i = args.indexOf(key); return i >= 0 ? args[i + 1] : undefined; };
    if (sub === "list" || !sub) {
      const clips = await listClips(dir);
      console.log(`Движки: ${enabledEngines().join(", ") || "ни одного не включено в настройках Cutroom"}.`);
      if (!clips.length) console.log("Клипов нет.");
      for (const c of clips) console.log(`  ${c.name} — ${c.engine}, ${c.duration} с, ${c.width}×${c.height} @ ${c.fps}: ${c.rendered.join(", ") || "не отрендерен"}`);
      return;
    }
    if (!name) throw new Error("Укажите имя клипа.");
    if (sub === "new") {
      const clip = await newClip(dir, name, { engine: flag("--engine"), duration: flag("--duration") });
      console.log(`Клип ${name}: clips/${name}/, ${clip.engine}, ${clip.duration} с, ${clip.width}×${clip.height} @ ${clip.fps} к/с.`);
      console.log(`Стиль ролика${clip.look ? ` «${clip.look}»` : ""}: clips/${name}/look.css — шрифты пакета и цвета переменными (var(--background), var(--accent), var(--display-font)…), уже подключён.`);
      console.log(`Правила движка: ${clip.guide}. Порядок работы с клипом: guide/clips.md.`);
      return;
    }
    if (sub === "look") { console.log(`look.css обновлён: ${(await refreshLook(dir, name)) ?? "тема пакета"}.`); return; }
    if (sub === "check") { process.exitCode = (await checkClip(dir, name, io)).code ? 2 : 0; return; }
    if (sub === "still") { const r = await clipStills(dir, name, args, io); if (r.code) process.exitCode = 2; else console.log(`Кадры: clips/${name}/stills/`); return; }
    if (sub === "render") {
      const r = await renderClip(dir, name, { alpha: args.includes("--alpha"), ...io });
      console.log(`\nГотово: ${r.file}. В graphics.json: { "type": "video", "start": …, "end": …, "props": { "file": "${r.file}" } } — длина элемента в склейке около ${r.duration} с.`);
      return;
    }
    if (sub === "run") {
      const at = args.indexOf("--");
      const r = await runInClip(dir, name, at >= 0 ? args.slice(at + 1) : args, io);
      process.exitCode = r.code;
      return;
    }
    throw new Error(`Неизвестная команда clip ${sub}.\n\n${HELP}`);
  }

  if (command === "image") {
    const [name, ...args] = rest;
    const flag = (key) => { const i = args.indexOf(key); return i >= 0 ? args[i + 1] : undefined; };
    const settings = imagesSnapshot();
    if (sub === "list" || !sub) {
      const images = await listImages(dir);
      console.log(settings.available
        ? `Генерация через Codex: ${images.length} из ${settings.limit} картинок на ролик, каждую можно переделать ${REDO_LIMIT} раза.`
        : `Генерация недоступна: ${settings.enabled ? "Codex CLI не подключён" : "выключена в настройках"}.`);
      for (const i of images) console.log(`  ${i.file} — ${i.width}×${i.height}, ${i.background === "scene" ? "сцена" : "без фона"}: ${i.prompt}`);
      return;
    }
    if (sub !== "new") throw new Error(`Неизвестная команда image ${sub}.\n\n${HELP}`);
    if (!name) throw new Error("Укажите имя картинки.");
    const entry = await generateImage(dir, name, {
      prompt: flag("--prompt"),
      shape: flag("--shape") ?? "square",
      background: flag("--background") ?? "transparent",
      again: args.includes("--again"),
      onProgress: (message) => process.stderr.write(`${message}…\n`),
    });
    console.log(`Готово: ${entry.file}, ${entry.width}×${entry.height}, ${entry.seconds} с. Открой файл и посмотри: подходит ли к стилю и смыслу сцены.`);
    console.log(entry.background === "scene"
      ? `В graphics.json: { "type": "image", "start": …, "end": …, "props": { "file": "${entry.file}" } }.`
      : `В graphics.json: { "type": "sticker", "start": …, "end": …, "props": { "file": "${entry.file}" } } — как иллюстрация пакета, с подписью caption по желанию.`);
    console.log("Запиши в reply.md, что картинка сгенерирована и зачем.");
    return;
  }

  if (command === "gfx" && sub === "moves") {
    const { sheet, moves } = await renderMovesSheet(dir, { onProgress: (message) => process.stderr.write(`${message}…\n`) });
    console.log(`Лист движений: ${sheet} — строка на движение, шесть кадров. Открой и выбери по картинке.`);
    for (const m of moves) console.log(`  ${m.name} — ${m.say}`);
    console.log("Как вызывать: guide/motion.md.");
    return;
  }

  if (command === "gfx" && sub === "illustrations") {
    const { sheets, count } = await renderIllustrationsSheet(dir);
    if (!count) { console.log("В пакете вкуса нет иллюстраций."); return; }
    console.log(`Иллюстраций ${count}. Листы по группам (подпись под картинкой — её id):`);
    for (const sheet of sheets) console.log(`  ${sheet.file} — ${sheet.group}, ${sheet.count}`);
    console.log("Описания — illustrations.md.");
    return;
  }

  if (command === "gfx" && sub === "still") {
    await needCutVideo(dir);
    const times = await programTimes(dir, rest);
    const cut = await readJson(path.join(dir, "out", "cut.json"));
    const { written, warnings, transitions } = await renderStills(dir, times, {
      duration: version.media.duration,
      size: { width: cut.width, height: cut.height },
      // A frame inside a transition needs the cut as separate pieces; made once, then kept.
      pieces: () => ensureCutPieces(dir, { onProgress: progressLine }),
      onProgress: (message) => process.stderr.write(`${message}…\n`),
    });
    for (const [i, file] of written.entries()) console.log(`${path.relative(dir, file)}${transitions[i] ? `  — переход ${transitions[i]}` : ""}`);
    for (const warning of warnings) console.log(`! ${warning}`);
    return;
  }

  if (command === "gfx" && sub === "review") {
    await needCutVideo(dir);
    const cut = await readJson(path.join(dir, "out", "cut.json"));
    const report = await reviewGraphics(dir, {
      duration: version.media.duration,
      size: { width: cut.width, height: cut.height },
      onProgress: (message) => process.stderr.write(`${message}…\n`),
    });
    const mark = { pass: "ок", warn: "внимание", fail: "ОШИБКА" };
    for (const c of report.camera.cuts) {
      const result = c.skip ? `пропуск (${c.skip})` : `${c.warn ? "⚠ " : ""}${(c.delta * 100).toFixed(1)}% высоты после кадрирования`;
      console.log(`Глаза, кадры ${c.frame - 1}/${c.frame} — ${result}`);
    }
    for (const message of report.camera.warnings) console.log(message);
    if (!report.faces) console.log("Лицо в записи не найдено: проверка лица пропущена, смотри кадры глазами.");
    for (const o of report.overlays) {
      console.log(`${o.id} ${o.type}${o.component ? `/${o.component}` : ""}: ${mark[o.status]}  (кадр ${o.still})`);
      if (o.presenter?.sheets?.length) console.log(`  Открой кадры кружка и стыков: ${o.presenter.sheets.join(", ")}. Проверь взгляд. Если автор читает с экрана, убери кружок на этом отрезке.`);
      for (const sample of o.samples) for (const problem of sample.problems) console.log(`  ${sample.seconds.toFixed(2)} с склейки: ${problem}`);
    }
    if (report.sheets.length) console.log(`Лист кадров по порядку элементов: ${report.sheets.join(", ")} — открой и посмотри.`);
    if (report.sceneSheets?.length) console.log(`Сцены в движении (начало, середина, конец; строка на сцену): ${report.sceneSheets.join(", ")}.`);
    const slides = weakTransitions(report.transitions);
    for (const t of slides) console.log(`ОШИБКА ${t}`);
    console.log("\nТеперь строгий критик (AGENTS.md): посмотри листы как зритель, который видит ролик впервые на телефоне, найди слабые места, исправь и запиши в critique.md.");
    if (report.status === "fail") console.log("\nЕсть ошибки раскладки: поправь position, размеры или время элемента и запусти проверку снова.");
    if (slides.length) console.log("\nЕсть стыки-слайды: сделай перенос и запусти проверку снова.");
    if (report.status === "fail" || slides.length) process.exitCode = 2;
    return;
  }

  throw new Error(`Неизвестная команда.\n\n${HELP}`);
}

main(process.argv.slice(2)).catch((error) => {
  console.error(`Ошибка: ${error.message}`);
  process.exitCode = 1;
});
