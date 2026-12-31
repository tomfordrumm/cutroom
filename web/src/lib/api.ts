export type Stage = "draft" | "editing" | "review" | "accepted"
export type AgentId = "claude" | "codex" | "none"

export type Job = {
  id: number
  kind: "edit" | "final"
  /** paused: the agent hit its subscription's usage limit; the edit continues from where it stopped. */
  status: "queued" | "running" | "paused" | "done" | "failed" | "cancelled"
  step: string | null
  progress: number | null
  error: string | null
}

/**
 * What the editing agent spent. costUsd is at API list prices (Claude Code);
 * subscriptionUsd is its share of the Claude plan (null without a known plan).
 * Codex reports no cost.
 */
export type Usage = {
  runs: number
  inputTokens: number
  cacheWriteTokens: number
  cacheReadTokens: number
  outputTokens: number
  thinkingTokens: number
  tokens: number
  costUsd: number | null
  subscriptionUsd: number | null
  unpricedRuns: number
}
/** How the plan is split: its price, the last 30 days of work at API prices, this month's rate. */
export type Subscription = {
  plan: { usd: number; name: string | null; auto: boolean } | null
  recentUsd: number | null
  rate: number | null
}
export type UsageSummary = {
  total: Usage
  byModel: (Usage & { agent: string; model: string | null })[]
  byMonth: (Usage & { month: string })[]
  videos: (Usage & { id: number; title: string; stage: Stage; latestVersion: number | null; lastRunAt: string | null })[]
  subscription: Subscription
}

export type Video = {
  id: number
  title: string
  brief: string
  stage: Stage
  latest_version: number | null
  accepted_version: number | null
  /** Set while the video is in the archive, off the board. */
  archived_at: string | null
  created_at: string
  updated_at: string
  job: Job | null
  usage: Usage
}

/** Fractions of the visible frame, measured from its top left. */
export type Region = { x: number; y: number; width: number; height: number }

export type Message = {
  region: Region | null
  id: number
  version: number | null
  role: "user" | "agent" | "system"
  body: string
  created_at: string
  ref_version: number | null
  at_seconds: number | null
  source_seconds: number | null
  /** End of a commented stretch; null for a comment on one moment. */
  end_seconds: number | null
  source_end_seconds: number | null
  context: string | null
  /** File names in the video's materials (assets/) attached to the comment. */
  attachments: string[]
}

/** A stretch of program time the author selected on the timeline. */
export type Range = { start: number; end: number }

export type Version = {
  hasReference: boolean
  number: number
  name: string
  createdAt: string
  durationSeconds: number | null
  removedSeconds: number | null
  agent: AgentId | null
  model: string | null
  buildSeconds: number | null
  /** Frame size of preview.mp4 and cut.mp4; final.mp4 is rendered in full. */
  previewSize: { width: number; height: number } | null
  files: string[]
  usage: Usage | null
}

export type MediaFile = { name: string; kind: "audio" | "image" | "video"; size: number; duration: number | null; width: number | null; height: number | null; hasAudio: boolean }
export type Engine = {
  id: "hyperframes" | "onetake"; name: string; version?: string; license: string; licenseUrl?: string; proUrl?: string; homepage: string
  bundled: boolean; installed: boolean; enabled: boolean; edition?: "free" | "pro" | null; acceptedAt?: string | null; installedAt?: string | null
  revision?: string | null; installing?: { step: string; startedAt: string } | null; error?: string | null
}
export type Engines = { engines: Engine[] }
export type BuiltinSounds = { role: string; description: string; files: { name: string; duration: number }[] }[]
export type Library = { categories: { id: "music" | "sfx" | "other"; label: string; files: MediaFile[] }[]; defaultMusic: string | null; builtinSounds?: BuiltinSounds }
/** Something the agent proposes to keep beyond this version; the author answers yes or no. */
export type Proposal =
  | { kind: "dictionary"; id: number; version: number | null; status: "proposed" | "accepted" | "rejected"; from: string | null; to: string; scope: "all" | "video"; reason: string | null }
  | { kind: "taste"; id: number; version: number | null; status: "proposed" | "accepted" | "rejected"; text: string; reason: string | null }

export type VisualReference = { kind: "file" | "url"; name: string; duration: number; width: number; height: number; frames: number }
export type VideoDetail = Video & { reference: VisualReference | null; sources: string[]; assets: MediaFile[]; versions: Version[]; messages: Message[]; proposals: Proposal[] }

export type Segment = { programStart: number; programEnd: number; sourceStart: number; sourceEnd: number }
export type Word = { start: number; end: number; text: string; source: number }
export type PlacedOverlay = { id: string; type: string; component?: string; start: number; end: number; label: string }
export type Timeline = { version: number; duration: number; segments: Segment[]; words: Word[]; overlays: PlacedOverlay[]; waveform: string | null }

export type AppState = {
  onboarded: boolean
  agent: AgentId
  agentLabels: Record<AgentId, string>
  agentStatus: { claude: boolean; codex: boolean }
  agentModels: Record<"claude" | "codex", { model: string; effort: string }>
  efforts: Record<"claude" | "codex", string[]>
  pack: string
  defaults: { language?: string }
  whisperModel: string
  defaultMusic: string | null
  jobConcurrency: number
  sound: Sound
  soundDefaults: Sound
  soundLimits: Record<keyof Sound, [number, number]>
  maxConcurrency: number
  machine: { cpus: number; memoryGb: number; suggested: number }
  disk: Disk | null
  authRequired: boolean
}

/** The disk Cutroom's data lives on; `low` under a tenth of it, between 10 and 50 GB. */
export type Disk = { total: number; free: number; low: boolean }
export type StorageVideo = {
  id: number
  title: string | null
  stage: Stage | null
  archived: boolean
  bytes: number
  parts: { sources: number; assets: number; versions: number; other: number }
}
export type Storage = {
  disk: Disk | null
  videos: StorageVideo[]
  totals: { videos: number; library: number; system: number; cutroom: number }
  measuredAt: string
}

export type Sound = { targetLufs: number; sfxDb: number; musicDb: number; musicPauseDb: number }

export type NotifyEvent = "review" | "failed" | "final"
export type Telegram = {
  configured: boolean
  bot: string | null
  connected: boolean
  chatName: string | null
  link: string | null
  events: Record<NotifyEvent, boolean>
  eventLabels: Record<NotifyEvent, string>
  publicUrl: string | null
  lastError: { at: string; message: string } | null
  lastSentAt: string | null
}

export type Pack = {
  id: string
  name: string
  version: string
  description?: string
  author?: string
  license?: string
  builtin: boolean
  components?: string[]
  replaces?: Record<string, string>
  error?: string
}
export type Packs = { active: string | null; packs: Pack[] }

export type Taste = { profile: string; answers: Record<string, string>; refs: string[] }

export type DictionaryEntry = {
  id: number
  from: string | null
  to: string
  videoId: number | null
  videoTitle: string | null
  status: "active" | "proposed" | "rejected"
  source: "author" | "agent"
  note: string | null
  version: number | null
  createdAt: string
}
export type WhisperModel = { id: string; label: string; size: string; note: string; downloaded: boolean }
export type Dictionary = { entries: DictionaryEntry[]; model: string; models: WhisperModel[] }

export class ApiError extends Error {
  status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

export async function api<T = unknown>(path: string, options: RequestInit & { json?: unknown } = {}): Promise<T> {
  const { json, ...init } = options
  const res = await fetch(path, {
    ...init,
    headers: json !== undefined ? { "content-type": "application/json", ...init.headers } : init.headers,
    body: json !== undefined ? JSON.stringify(json) : init.body,
  })
  const type = res.headers.get("content-type") ?? ""
  const data = type.includes("json") ? await res.json() : await res.text()
  if (!res.ok) {
    if (res.status === 401 && !path.startsWith("/api/login") && location.hash !== "#/login") location.hash = "#/login"
    throw new ApiError(res.status, (data as { error?: string })?.error ?? `Ошибка ${res.status}`)
  }
  return data as T
}

export const post = <T = unknown>(path: string, json: unknown = {}) => api<T>(path, { method: "POST", json })
export const put = <T = unknown>(path: string, json: unknown = {}) => api<T>(path, { method: "PUT", json })
export const patch = <T = unknown>(path: string, json: unknown = {}) => api<T>(path, { method: "PATCH", json })

/** Raw PUT of a file with upload progress (fetch has no upload progress). */
export function upload<T = unknown>(url: string, file: File, onProgress: (percent: number) => void): Promise<T> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest()
    xhr.open("PUT", url)
    xhr.upload.onprogress = (e) => e.lengthComputable && onProgress(Math.floor((e.loaded / e.total) * 100))
    xhr.onload = () => {
      // A proxy can return an HTML error page for large uploads.
      let body
      try { body = xhr.responseText ? JSON.parse(xhr.responseText) : {} }
      catch { reject(new ApiError(xhr.status, `Неожиданный ответ сервера (${xhr.status})`)); return }
      if (xhr.status >= 200 && xhr.status < 300) resolve(body as T)
      else reject(new ApiError(xhr.status, body?.error ?? `Ошибка ${xhr.status}`))
    }
    xhr.onerror = () => reject(new Error("Сеть недоступна"))
    xhr.send(file)
  })
}

export const STAGES: [Stage, string][] = [
  ["draft", "Черновик"],
  ["editing", "В монтаже"],
  ["review", "На проверке"],
  ["accepted", "Принято"],
]
export const STAGE_LABEL = Object.fromEntries(STAGES) as Record<Stage, string>

/** "0:03.2" for a moment, "0:03.2–0:13.0" for a stretch. */
export const fmtSpan = (start: number, end?: number | null) => (end != null ? `${fmtTime(start, true)}–${fmtTime(end, true)}` : fmtTime(start, true))
export const fmtFrame = (t: number) => fmtTime(t) + "." + String(Math.floor(t * 1000 + 1e-6) % 1000).padStart(3, "0")
export const assetUrl = (videoId: number, name: string) => `/media/videos/${videoId}/assets/${encodeURIComponent(name)}`

export const vname = (n: number) => `v${String(n).padStart(3, "0")}`
export const fmtDate = (iso: string) =>
  new Date(iso).toLocaleString("ru-RU", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })

/** 75.4 → "1:15.4"; with `tenths: false` → "1:15". */
export function fmtTime(seconds: number | null | undefined, tenths = false) {
  if (seconds == null || !Number.isFinite(seconds)) return "—"
  const m = Math.floor(seconds / 60)
  const s = seconds - m * 60
  const whole = Math.floor(s)
  // The epsilon keeps 9.7 from showing as 9.6: 9.7 - 9 is 0.6999… in floating point.
  const tail = tenths ? `.${Math.min(9, Math.floor((s - whole) * 10 + 1e-6))}` : ""
  return `${m}:${String(whole).padStart(2, "0")}${tail}`
}

export const isActive = (job: Job | null | undefined): job is Job & { status: "queued" | "running" | "paused" } => !!job && (job.status === "queued" || job.status === "running" || job.status === "paused")

/** 1.3067 → "$1,31"; null → "—". */
export const fmtUsd = (value: number | null | undefined) =>
  value == null ? "—" : `$${value.toLocaleString("ru-RU", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
/** 4.1 ГБ, 820 МБ, 12 КБ. */
export function fmtBytes(bytes: number) {
  const units = ["Б", "КБ", "МБ", "ГБ", "ТБ"]
  let value = bytes
  let unit = 0
  while (value >= 1024 && unit < units.length - 1) { value /= 1024; unit += 1 }
  const digits = unit >= 3 && value < 100 ? 1 : 0
  return `${value.toFixed(digits).replace(".", ",")} ${units[unit]}`
}

/** 1485920 → "1,5 млн", 84000 → "84 тыс." */
export function fmtTokens(value: number) {
  if (value >= 1e6) return `${(value / 1e6).toLocaleString("ru-RU", { maximumFractionDigits: 1 })} млн`
  if (value >= 1e3) return `${Math.round(value / 1e3)} тыс.`
  return String(value)
}
/** What a run cost: out of the plan when it is known, else at API prices. */
export const usageUsd = (u: Usage) => u.subscriptionUsd ?? u.costUsd
/** "$0,13 · 1,5 млн токенов" or tokens only when no cost was reported. */
export const fmtUsage = (u: Usage) => [usageUsd(u) != null ? fmtUsd(usageUsd(u)) : null, `${fmtTokens(u.tokens)} токенов`].filter(Boolean).join(" · ")

export type AgentModel = { id: string; label: string; description: string; efforts: string[]; defaultEffort: string | null }
export type AgentModels = { models: AgentModel[]; error: string | null }
export type ImageGenerator = { generator: "codex"; codexSignedIn: boolean; enabled: boolean; available: boolean; limit: number; limits: { min: number; max: number; default: number } }

/** GET /api/version: this install and the newest published version. */
export type VersionInfo = {
  version: string
  revision: string | null
  image: string | null
  source: "published" | "local"
  installDir: string | null
  paused: { reason: string; since: string } | null
  latest: string | null
  updateAvailable: boolean
  checkedAt: string | null
  checkError: string | null
}
