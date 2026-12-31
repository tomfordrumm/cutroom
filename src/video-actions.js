// What the author can do with a video, wherever they do it from: the web page
// or the Telegram bot. Errors carry an HTTP-like `status` for the API.
import { stat } from "node:fs/promises";
import path from "node:path";
import { isVisual, visualScope } from "./visual-revision.js";
import { agentStatus, AGENT_LABELS } from "./agent.js";
import { videoDir, versionName } from "./config.js";
import { activeJob, addMessage, db, enqueueJob, getSetting, getVideo, resumeJob, updateVideo } from "./db.js";
import { assetsDir } from "./library.js";
import { listSources } from "./sources.js";
import { programToSource, versionTimeline, wordsAround } from "./timeline.js";

export class ActionError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

/**
 * Where a comment points on version `refVersion`: a moment, or a stretch when
 * `endSeconds` is at least a tenth of a second after `atSeconds`.
 */
export async function commentPin(videoId, refVersion, atSeconds, endSeconds = null) {
  const timeline = await versionTimeline(videoId, Number(refVersion)).catch(() => null);
  if (!timeline) throw new ActionError(400, "Нет такой версии");
  const clamp = (t) => Math.min(Math.max(Number(t), 0), timeline.duration);
  const at = clamp(atSeconds);
  const end = endSeconds != null && Number.isFinite(Number(endSeconds)) && clamp(endSeconds) - at >= 0.1 ? clamp(endSeconds) : null;
  // At a splice the frame on screen belongs to the incoming piece, while
  // the end of a range still points to the outgoing piece.
  const incoming = timeline.segments.find((s) => s.programStart === at);
  return {
    refVersion: Number(refVersion),
    atSeconds: at,
    sourceSeconds: incoming?.sourceStart ?? programToSource(timeline.segments, at),
    endSeconds: end,
    sourceEndSeconds: end == null ? null : programToSource(timeline.segments, end),
    context: wordsAround(timeline, at, 2.5, end) || null,
  };
}

/**
 * The author's comment for the next edit. `attachments` are file names already
 * in the video's materials; `safeName` cleans each one first.
 */
export async function addComment(videoId, { body, refVersion = null, atSeconds = null, endSeconds = null, region = null, attachments = [] }, safeName = (name) => name) {
  const text = String(body ?? "").trim();
  if (!text) throw new ActionError(400, "Пустое сообщение");
  const pinned = refVersion != null && atSeconds != null && Number.isFinite(Number(atSeconds));
  if (region != null && (!Number.isSafeInteger(refVersion) || refVersion < 1 || !Number.isFinite(atSeconds) || atSeconds < 0 || endSeconds != null)) {
    throw new ActionError(400, "Выберите один кадр версии для выделения области");
  }
  const pin = pinned ? await commentPin(videoId, refVersion, atSeconds, endSeconds) : {};
  if (region != null) {
    const { x, y, width, height } = region;
    if (![x, y, width, height].every(Number.isFinite) || x < 0 || y < 0 || width <= 0 || height <= 0 ||
        x + width > 1 || y + height > 1 || pin.atSeconds !== atSeconds) {
      throw new ActionError(400, "Проверьте границы области и время кадра");
    }
    const preview = path.join(videoDir(videoId), "versions", versionName(refVersion), "out", "preview.mp4");
    if (!await stat(preview).then((file) => file.isFile(), () => false)) throw new ActionError(400, "У версии нет превью");
    pin.region = { x, y, width, height };
  }
  if (isVisual([{ body: text }])) {
    try {
      await visualScope(getVideo(videoId), [{ body: text, at: pinned ? {
        version: versionName(Number(refVersion)), programSeconds: pin.atSeconds, programEndSeconds: pin.endSeconds,
      } : null }]);
    } catch (e) { throw new ActionError(400, e.message); }
  }
  if (!Array.isArray(attachments)) throw new ActionError(400, "attachments — список файлов");
  const files = [...new Set(attachments.map((name) => safeName(name)))];
  for (const name of files) {
    if (!(await stat(path.join(assetsDir(videoId), name)).then((info) => info.isFile(), () => false))) throw new ActionError(400, `Нет файла ${name} в материалах`);
  }
  addMessage(videoId, "user", text, null, pin, files);
  updateVideo(videoId, {});
  return pin;
}

/** Comments written since the last edit, waiting for the next one. */
export function pendingComments(videoId) {
  return db.prepare("SELECT COUNT(*) AS n FROM messages WHERE video_id = ? AND role = 'user' AND version IS NULL").get(videoId).n;
}

/** Queues a new edit of the video. */
export async function startEdit(videoId) {
  const video = getVideo(videoId);
  if (!video) throw new ActionError(404, "Ролик не найден");
  if (activeJob(video.id)) throw new ActionError(409, "Монтаж уже идёт");
  if (!(await listSources(video.id)).length) throw new ActionError(400, "Сначала загрузите исходник");
  const agent = getSetting("agent", "none");
  if (agent !== "none" && !agentStatus()[agent]) throw new ActionError(400, `${AGENT_LABELS[agent]} не подключён: войдите в терминале настроек`);
  enqueueJob(video.id, "edit");
  updateVideo(video.id, { stage: "editing", accepted_version: null });
  addMessage(video.id, "system", video.latest_version ? "Отправлено на перемонтаж." : "Отправлено в монтаж.");
  return getVideo(video.id);
}

/** Continue an edit paused at the agent's usage limit: the same version, the agent's own session. */
export function continueEdit(videoId) {
  const video = getVideo(videoId);
  if (!video) throw new ActionError(404, "Ролик не найден");
  const job = activeJob(video.id);
  if (job?.status !== "paused") throw new ActionError(409, "Монтаж не на паузе");
  resumeJob(job.id);
  addMessage(video.id, "system", "Продолжаю монтаж после лимита.");
  return getVideo(video.id);
}

/** Accepts `version` (the latest by default) and queues its final render. */
export function acceptVersion(videoId, version = null) {
  const video = getVideo(videoId);
  if (!video) throw new ActionError(404, "Ролик не найден");
  const number = Number(version ?? video.latest_version);
  if (!number) throw new ActionError(400, "Нет версии для приёмки");
  if (activeJob(video.id)) throw new ActionError(409, "Дождитесь окончания монтажа");
  updateVideo(video.id, { stage: "accepted", accepted_version: number });
  addMessage(video.id, "system", `Версия ${versionName(number)} принята. Рендерю финал в полном разрешении.`, number);
  enqueueJob(video.id, "final", number);
  return getVideo(video.id);
}
