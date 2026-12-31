import { useIsMutating, useQuery, useQueryClient } from "@tanstack/react-query"
import {
  Archive, ArchiveRestore, ArrowLeft, Check, Columns2, Download, FileJson, FileVideo, Maximize, MessageSquarePlus, Paperclip, Pause, Play, RotateCcw, ScrollText, Square,
  Scan, Scissors, Trash2, Upload, Volume2, VolumeX, Wand2, X,
} from "lucide-react"
import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { Link, useNavigate, useParams } from "react-router-dom"
import { toast } from "sonner"
import { useAppState } from "@/App"
import { FrameRegion } from "@/components/FrameRegion"
import { CommentFiles, PickedFiles } from "@/components/CommentFiles"
import { MEDIA_ACCEPT } from "@/components/MediaFiles"
import { storageQuery } from "@/components/StorageSettings"
import { SpokenLine, Timeline } from "@/components/Timeline"
import { VideoAssets } from "@/components/VideoAssets"
import { ReferenceComparison } from "@/components/ReferenceComparison"
import { VideoReference } from "@/components/VideoReference"
import { agentReady } from "@/lib/reference"
import { VideoChat } from "@/components/VideoChat"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Progress } from "@/components/ui/progress"
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { Textarea } from "@/components/ui/textarea"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import {
  api, fmtBytes, fmtFrame, fmtSpan, fmtTime, fmtTokens, fmtUsage, fmtUsd, isActive, patch, post, STAGE_LABEL, upload, vname, type Message, type Range, type Region, type Timeline as TimelineData, type Usage, type VideoDetail,
} from "@/lib/api"
import { cn } from "@/lib/utils"

const STAGE_TONE: Record<string, string> = {
  draft: "",
  editing: "text-amber-600 dark:text-amber-400",
  review: "text-sky-600 dark:text-sky-400",
  accepted: "text-emerald-600 dark:text-emerald-400",
}

/** iPhone Safari has no element fullscreen; its video player has its own. */
function enterFullscreen(video: HTMLVideoElement | null) {
  if (!video) return
  const ios = video as HTMLVideoElement & { webkitEnterFullscreen?: () => void }
  if (video.requestFullscreen) video.requestFullscreen().catch(() => ios.webkitEnterFullscreen?.())
  else ios.webkitEnterFullscreen?.()
}

function typingTarget(target: EventTarget | null) {
  const el = target as HTMLElement | null
  return !!el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.isContentEditable || !!el.closest(".xterm"))
}

function SourceUpload({ video, compact = false, onBusy }: { video: VideoDetail; compact?: boolean; onBusy: (busy: boolean) => void }) {
  const input = useRef<HTMLInputElement>(null)
  const [progress, setProgress] = useState<number | null>(null)
  const [over, setOver] = useState(false)
  const queryClient = useQueryClient()
  const locked = isActive(video.job) || progress !== null
  const send = async (file: File) => {
    if (locked) return
    onBusy(true)
    setProgress(0)
    try {
      await upload(`/api/videos/${video.id}/sources?name=${encodeURIComponent(file.name)}`, file, setProgress)
      await queryClient.invalidateQueries({ queryKey: ["video", video.id] })
    } catch (error) {
      toast.error((error as Error).message)
    } finally {
      setProgress(null)
      onBusy(false)
    }
  }
  const picker = <input ref={input} type="file" accept="video/*" hidden onChange={(e) => e.target.files?.[0] && send(e.target.files[0])} />
  if (compact) {
    return (
      <>
        {picker}
        <Button size="sm" variant="outline" aria-label="Заменить исходник" disabled={locked} onClick={() => input.current?.click()}>
          <Upload /> {progress !== null ? `${progress}%` : "Заменить"}
        </Button>
      </>
    )
  }
  return (
    <div
      onDragOver={(e) => { e.preventDefault(); setOver(true) }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => { e.preventDefault(); setOver(false); const f = e.dataTransfer.files[0]; if (f) send(f) }}
      className={cn("grid aspect-video w-full place-content-center justify-items-center gap-3 rounded-2xl border-2 border-dashed text-muted-foreground", over && "border-primary bg-primary/5")}
    >
      {picker}
      <Upload className="size-8" />
      <div>Перетащите запись сюда</div>
      {progress !== null ? <Progress value={progress} className="w-48" /> : <Button variant="outline" onClick={() => input.current?.click()}>Выбрать файл</Button>}
    </div>
  )
}

const ACCEPTED = new Set(MEDIA_ACCEPT.any.split(","))
const accepted = (file: File) => ACCEPTED.has(file.name.slice(file.name.lastIndexOf(".")).toLowerCase())

type Draft = { start: number; end?: number; region?: Region; cut?: boolean }

/**
 * Inline draft for a comment pinned to one moment or a stretch of a version, with
 * files to put there. Enter adds it, Shift+Enter is a new line. Files go to the
 * video's materials when the comment is added, not when they are picked.
 */
function CommentComposer({ videoId, version, at, onDone, onRedraw }: { videoId: number; version: number; at: Draft; onRedraw: () => void; onDone: (added: boolean) => void }) {
  const [text, setText] = useState(at.cut ? "Вырезать этот отрезок." : "")
  const [busy, setBusy] = useState<string | null>(null)
  const [files, setFiles] = useState<{ file: File; preview: string }[]>([])
  const [over, setOver] = useState(false)
  const input = useRef<HTMLInputElement>(null)
  const filesRef = useRef(files)
  useEffect(() => { filesRef.current = files }, [files])
  useEffect(() => () => filesRef.current.forEach((f) => URL.revokeObjectURL(f.preview)), [])

  const pick = (list: File[]) => {
    const good = list.filter(accepted)
    if (good.length < list.length) toast.error(`Этот тип файла не подходит. Можно: ${MEDIA_ACCEPT.any.replaceAll(",", ", ")}`)
    setFiles((current) => [...current, ...good.map((file) => ({ file, preview: URL.createObjectURL(file) }))])
  }
  const removeFile = (index: number) => setFiles((current) => {
    URL.revokeObjectURL(current[index].preview)
    return current.filter((_, i) => i !== index)
  })
  const add = async () => {
    if (!text.trim() || busy) return
    const attachments: string[] = []
    try {
      for (const [index, { file }] of files.entries()) {
        const label = files.length > 1 ? `${index + 1} из ${files.length}` : file.name
        setBusy(`${label} · 0%`)
        const saved = await upload<{ name: string }>(`/api/videos/${videoId}/assets?unique=1&name=${encodeURIComponent(file.name)}`, file, (p) => setBusy(`${label} · ${p}%`))
        attachments.push(saved.name)
      }
      setBusy("Добавляю…")
      await post(`/api/videos/${videoId}/messages`, { body: text, refVersion: version, atSeconds: at.start, endSeconds: at.end ?? null, region: at.region, attachments })
      onDone(true)
    } catch (error) {
      toast.error((error as Error).message)
      setBusy(null)
    }
  }
  return (
    <div
      className={cn("grid gap-2 rounded-md", over && "ring-2 ring-primary ring-offset-4 ring-offset-popover")}
      onDragOver={(e) => { e.preventDefault(); setOver(true) }}
      onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setOver(false) }}
      onDrop={(e) => { e.preventDefault(); setOver(false); pick([...e.dataTransfer.files]) }}
    >
      <div className="text-xs text-muted-foreground">
        {at.region ? "Область кадра" : at.end != null ? "Отрезок" : "Кадр"} <span className="font-medium text-foreground tabular-nums">{at.end != null ? fmtSpan(at.start, at.end) : fmtFrame(at.start)}</span>
        {at.end != null && <span className="tabular-nums"> ({(at.end - at.start).toFixed(1).replace(".", ",")} с)</span>} · {vname(version)}
        {at.region && <Button variant="link" size="xs" disabled={!!busy} onClick={onRedraw}>Выделить заново</Button>}
      </div>
      <Textarea
        autoFocus
        rows={2}
        disabled={!!busy}
        value={text}
        onChange={(e) => setText(e.target.value)}
        onPaste={(e) => { const pasted = [...e.clipboardData.files]; if (pasted.length) { e.preventDefault(); pick(pasted) } }}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); add() }
          if (e.key === "Escape") onDone(false)
        }}
        placeholder={files.length ? "Что сделать с этим файлом здесь?" : at.region ? "Что исправить в выделенной области?" : at.end != null ? "Что поправить на этом отрезке?" : "Что поправить в этом месте?"}
      />
      <PickedFiles files={files} onRemove={removeFile} />
      <input ref={input} type="file" multiple accept={MEDIA_ACCEPT.any} hidden onChange={(e) => { pick([...(e.target.files ?? [])]); e.target.value = "" }} />
      <div className="flex items-center justify-between gap-2">
        <Tooltip>
          <TooltipTrigger asChild>
            <Button size="sm" variant="ghost" className="-ml-2 text-muted-foreground" disabled={!!busy} onClick={() => input.current?.click()}>
              <Paperclip /> Файл
            </Button>
          </TooltipTrigger>
          <TooltipContent>Картинка, видео или звук для этого места. Можно перетащить или вставить</TooltipContent>
        </Tooltip>
        <div className="flex items-center gap-2">
          {busy ? <span className="max-w-32 truncate text-xs text-muted-foreground tabular-nums">{busy}</span> : <Button size="sm" variant="ghost" onClick={() => onDone(false)}>Отмена</Button>}
          <Button size="sm" disabled={!text.trim() || !!busy} onClick={add}>Добавить</Button>
        </div>
      </div>
    </div>
  )
}

function LogDialog({ videoId, version, open, onOpenChange }: { videoId: number; version: number; open: boolean; onOpenChange: (o: boolean) => void }) {
  const log = useQuery({ queryKey: ["log", videoId, version], queryFn: () => api<string>(`/api/videos/${videoId}/versions/${version}/log`), enabled: open })
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-4xl">
        <DialogHeader><DialogTitle>Лог агента {vname(version)}</DialogTitle></DialogHeader>
        <pre className="max-h-[65vh] overflow-auto rounded-lg bg-muted p-3 text-xs whitespace-pre-wrap">{log.data ?? "Загружаю…"}</pre>
      </DialogContent>
    </Dialog>
  )
}

export default function VideoPage() {
  const id = Number(useParams().id)
  return <VideoReview key={id} id={id} />
}

function VideoReview({ id }: { id: number }) {
  const queryClient = useQueryClient()
  const { data: state } = useAppState()
  const video = useQuery({ queryKey: ["video", id], queryFn: () => api<VideoDetail>(`/api/videos/${id}`), refetchInterval: 2000 })
  const data = video.data
  const updatingReference = useIsMutating({ mutationKey: ["reference", id] }) > 0
  const [uploadingSource, setUploadingSource] = useState(false)
  const [starting, setStarting] = useState(false)

  const [compare, setCompare] = useState(false)
  const [selected, setSelected] = useState<number | null>(null)
  const [followLatest, setFollowLatest] = useState(true)
  const [playing, setPlaying] = useState(false)
  // Keep the last audible level even when the slider is dragged to zero.
  const [sound, setSound] = useState({ level: 100, muted: false })
  const volume = sound.muted ? 0 : sound.level
  const changeVolume = useCallback((level: number) => {
    setSound((old) => level <= 0 ? { ...old, muted: true } : { level: Math.min(100, level), muted: false })
  }, [])
  const toggleMute = useCallback(() => setSound((old) => ({ ...old, muted: !old.muted })), [])
  const [currentTime, setCurrentTime] = useState(0)
  const [commentAt, setCommentAt] = useState<Draft | null>(null)
  const [drawing, setDrawing] = useState(false)
  const [shown, setShown] = useState<number | null>(null)
  const [mediaDuration, setMediaDuration] = useState(0)
  const [aspect, setAspect] = useState<number | null>(null)
  const [skipping, setSkipping] = useState(false)
  const editing = drawing || !!commentAt
  // A selection belongs to the version it was made on.
  const [marked, setMarked] = useState<(Range & { version: number | null }) | null>(null)
  const [brief, setBrief] = useState<string | null>(null)
  const [logOpen, setLogOpen] = useState(false)
  const videoRef = useRef<HTMLVideoElement>(null)
  const pendingSeek = useRef<number | null>(null)

  const latest = data?.latest_version ?? null
  const versionNumber = followLatest || !data?.versions.some((v) => v.number === selected) ? latest : selected
  const version = data?.versions.find((v) => v.number === versionNumber) ?? null
  const selection = useMemo<Range | null>(() => (marked && marked.version === versionNumber ? { start: marked.start, end: marked.end } : null), [marked, versionNumber])
  const setSelection = useCallback((range: Range | null) => {
    setSkipping(false)
    setMarked(range && { ...range, version: versionNumber })
  }, [versionNumber])
  const preview = version?.files.includes("preview.mp4")
  const comparable = preview && version?.hasReference
  const comparing = compare && comparable
  useEffect(() => {
    if (videoRef.current) videoRef.current.volume = sound.level / 100
  }, [sound.level, versionNumber])
  const timeline = useQuery({
    queryKey: ["timeline", id, versionNumber],
    queryFn: () => api<TimelineData>(`/api/videos/${id}/versions/${versionNumber}/timeline`),
    enabled: versionNumber != null,
    staleTime: Infinity,
  })

  const programDuration = timeline.data?.duration
  const canAnnotate = !!preview && !!programDuration

  // Smooth playhead while playing; `timeupdate` alone fires only ~4 times a second.
  useEffect(() => {
    if (!playing) return
    let frame = 0
    const tick = () => {
      const el = videoRef.current
      if (el) {
        if (skipping && selection && !el.seeking && el.currentTime >= selection.start && el.currentTime < selection.end) {
          el.currentTime = Math.min(el.duration, selection.end)
        }
        setCurrentTime(el.currentTime)
      }
      frame = requestAnimationFrame(tick)
    }
    frame = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(frame)
  }, [playing, skipping, selection])

  const seek = useCallback((t: number) => {
    if (!videoRef.current) return
    setShown(null)
    videoRef.current.currentTime = t
    setCurrentTime(t)
  }, [])
  const togglePlay = useCallback(() => {
    const el = videoRef.current
    if (!el || editing) return
    if (el.paused) el.play().catch(() => {})
    else el.pause()
  }, [editing])
  const freeze = useCallback(() => {
    videoRef.current?.pause()
    setShown(null)
    setSkipping(false)
    setSelected(versionNumber)
    setFollowLatest(false)
  }, [versionNumber])
  const openComment = useCallback((cut = false) => {
    if (!canAnnotate || !videoRef.current) return
    freeze()
    setCommentAt(selection ? { ...selection, cut } : { start: Math.min(programDuration!, videoRef.current.currentTime) })
  }, [canAnnotate, programDuration, selection, freeze])
  const startDrawing = useCallback(() => {
    if (!canAnnotate || !videoRef.current?.videoWidth) return
    freeze()
    setSelection(null)
    setDrawing(true)
  }, [canAnnotate, freeze, setSelection])
  useEffect(() => {
    if (drawing) videoRef.current?.scrollIntoView({ block: "nearest" })
  }, [drawing])
  // I and O mark the start and the end of a stretch at the playhead, as in editing apps.
  const markEdge = useCallback((edge: "start" | "end") => {
    const t = Math.round((videoRef.current?.currentTime ?? 0) * 10) / 10
    const current = selection
    const start = edge === "start" ? t : current?.start ?? 0
    const end = edge === "end" ? t : current?.end ?? videoRef.current?.duration ?? t
    // I after the end (or O before the start) starts a new stretch at the playhead.
    if (end - start >= 0.1) setSelection({ start, end })
    else if (edge === "start") setSelection({ start: t, end: Math.min(t + 1, videoRef.current?.duration ?? t + 1) })
    else setSelection({ start: Math.max(0, t - 1), end: t })
  }, [selection, setSelection])
  const jump = (m: Message) => {
    if (editing) { toast.info("Сначала добавьте или отмените правку"); return }
    if (!data?.versions.some((v) => v.number === m.ref_version && v.files.includes("preview.mp4"))) {
      toast.error("Превью этой версии недоступно")
      return
    }
    const el = videoRef.current
    el?.pause()
    setSelection(null)
    setFollowLatest(false)
    setSelected(m.ref_version)
    if (m.ref_version === versionNumber && el?.readyState) seek(m.at_seconds!)
    else pendingSeek.current = m.at_seconds
    setShown(m.id)
    el?.scrollIntoView({ block: "nearest" })
  }

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey || document.querySelector('[role="dialog"]')) return
      if (drawing && e.key === "Escape") { setDrawing(false); return }
      const target = e.target as HTMLElement
      if (editing || (typingTarget(target) && !target.matches('input[type="range"]'))) return
      if (target.closest("select") || (target.closest('[role="tab"]') && e.key.startsWith("Arrow")) || (e.key === " " && target.closest("button,a"))) return
      if (target.matches('input[type="range"]') && e.key.startsWith("Arrow")) return
      const el = videoRef.current
      if (!el) return
      if (e.key === " " || e.code === "KeyK") { e.preventDefault(); togglePlay() }
      else if (e.code === "KeyM") { e.preventDefault(); toggleMute() }
      else if (e.key === "ArrowUp" || e.key === "ArrowDown") { e.preventDefault(); changeVolume(volume + (e.key === "ArrowUp" ? 5 : -5)) }
      else if (e.key === "ArrowLeft") { e.preventDefault(); seek(Math.max(0, el.currentTime - (e.shiftKey ? 5 : 1))) }
      else if (e.key === "ArrowRight") { e.preventDefault(); seek(Math.min(el.duration || 0, el.currentTime + (e.shiftKey ? 5 : 1))) }
      else if (e.code === "KeyC") { e.preventDefault(); openComment() }
      else if (e.code === "KeyR") { e.preventDefault(); startDrawing() }
      else if (e.code === "KeyI") { e.preventDefault(); markEdge("start") }
      else if (e.code === "KeyO") { e.preventDefault(); markEdge("end") }
      else if (e.key === "Escape") { setSelection(null); setShown(null) }
    }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [editing, drawing, togglePlay, toggleMute, changeVolume, volume, seek, openComment, startDrawing, markEdge, setSelection])

  if (!data) return null
  const refresh = () => queryClient.invalidateQueries({ queryKey: ["video", id] })
  const act = (path: string) => post(`/api/videos/${id}/${path}`).then(refresh).catch((e: Error) => toast.error(e.message))
  const running = isActive(data.job)
  const needsAgent = !!data.reference && !agentReady(state)
  const startEdit = async () => {
    setStarting(true)
    try { await act("edit") } finally { setStarting(false) }
  }
  const base = version ? `/media/videos/${id}/versions/${version.number}` : null
  const src = preview ? `${base}/preview.mp4` : data.sources[0] ? `/media/videos/${id}/sources/${encodeURIComponent(data.sources[0])}` : null
  const pins = data.messages.filter((m) => m.role === "user" && m.ref_version === versionNumber && m.at_seconds != null)
  const activePin = pins.find((m) => m.id === shown)
  const deleteComment = (m: Message) =>
    api(`/api/videos/${id}/messages/${m.id}`, { method: "DELETE" }).then(refresh).catch((e: Error) => toast.error(e.message))
  const duration = preview ? timeline.data?.duration ?? mediaDuration : mediaDuration
  const hasFinal = !!version?.files.includes("final.mp4")
  const previewP = version?.previewSize ? ` ${Math.min(version.previewSize.width, version.previewSize.height)}p` : ""

  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-5">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div className="grid gap-1">
          <Link to={data.archived_at ? "/?view=archive" : "/"} className="flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"><ArrowLeft className="size-4" /> {data.archived_at ? "Архив" : "Ролики"}</Link>
          <div className="flex flex-wrap items-center gap-3">
            <h1 className="text-2xl font-semibold tracking-tight">{data.title}</h1>
            <Badge variant="outline" className={STAGE_TONE[data.stage]}>{STAGE_LABEL[data.stage]}</Badge>
            {data.archived_at && <Badge variant="secondary"><Archive /> В архиве</Badge>}
            {data.usage?.runs > 0 && <span className="text-sm text-muted-foreground"><UsageNote usage={data.usage} label="Ролик" lead={false} /></span>}
          </div>
        </div>
        <div className="flex flex-wrap gap-2">
          {data.job?.status === "paused" ? (
            <>
              <Button onClick={() => act("resume")}><Play /> Продолжить</Button>
              <Button variant="outline" onClick={() => act("cancel")}><Square /> Остановить</Button>
            </>
          ) : running ? (
            <Button variant="outline" onClick={() => act("cancel")}><Square /> Остановить</Button>
          ) : (
            <>
              {data.stage !== "accepted" && (
                <Button variant={latest ? "outline" : "default"} disabled={!data.sources.length || editing || needsAgent || starting || uploadingSource || updatingReference} onClick={startEdit}>
                  <Wand2 /> {starting ? "Отправляю…" : latest ? "Перемонтировать" : "Отправить в монтаж"}
                </Button>
              )}
              {data.stage === "review" && latest && <Button disabled={editing || updatingReference} onClick={() => act("accept")}><Check /> Принять {vname(latest)}</Button>}
              {data.stage === "accepted" && <Button variant="outline" onClick={() => act("reopen")}><RotateCcw /> Вернуть на доработку</Button>}
            </>
          )}
          <ArchiveVideo video={data} running={running} />
          <DeleteVideo video={data} running={running} />
        </div>
      </div>

      {/* On a phone the two columns become one list, the chat right under the player */}
      <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-5 lg:grid-cols-[minmax(0,1fr)_420px]">
        <div className="grid min-w-0 gap-4 max-lg:contents">
          {data.versions.length > 0 && (
            <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
              <Tabs className="min-w-0 overflow-x-auto" value={String(versionNumber)} onValueChange={(v) => {
                const n = Number(v)
                pendingSeek.current = null
                setShown(null)
                setSelection(null)
                setSelected(n)
                setFollowLatest(n === latest)
              }}>
                <TabsList>
                  {data.versions.map((v) => (
                    <TabsTrigger disabled={editing} key={v.number} value={String(v.number)} className="tabular-nums">
                      {vname(v.number)}{v.number === data.accepted_version && <Check className="size-3.5 text-emerald-500" />}
                    </TabsTrigger>
                  ))}
                </TabsList>
              </Tabs>
              {comparable && (
                <Button variant={comparing ? "secondary" : "outline"} aria-pressed={comparing} onClick={() => setCompare(!compare)}>
                  <Columns2 /> {comparing ? "Закрыть сравнение" : "Сравнить с референсом"}
                </Button>
              )}
            </div>
          )}

          {src ? (
            <Card className="gap-0 overflow-hidden py-0">
              {comparing && version && (
                <div className="grid grid-cols-2 items-center py-2 text-center text-xs font-medium">
                  <span>Превью {vname(version.number)}</span>
                  <span className="px-1">Раскадровка референса</span>
                </div>
              )}
              <div className={cn("grid grid-cols-1", comparing && "grid-cols-2 gap-x-px")}>
                <div className="grid min-w-0 items-center bg-black">
                  <div className="relative mx-auto overflow-hidden" style={{ width: aspect ? `min(100%, ${(comparing ? 45 : 58) * aspect}svh)` : "100%" }}>
                    <video
                      key={src}
                      ref={videoRef}
                      src={src}
                      muted={sound.muted}
                      playsInline
                      preload="metadata"
                      className={cn("block w-full scroll-mt-16", !editing && "cursor-pointer")}
                      onClick={togglePlay}
                      onPlay={() => { setShown(null); setPlaying(true) }}
                      onPause={(e) => { setPlaying(false); setCurrentTime(e.currentTarget.currentTime) }}
                      onTimeUpdate={(e) => !playing && setCurrentTime(e.currentTarget.currentTime)}
                      onLoadStart={() => { setPlaying(false); setSkipping(false) }}
                      onLoadedMetadata={(e) => {
                        const el = e.currentTarget
                        setMediaDuration(el.duration)
                        setAspect(el.videoWidth / el.videoHeight)
                        el.volume = sound.level / 100
                        if (pendingSeek.current != null) {
                          el.currentTime = pendingSeek.current
                          pendingSeek.current = null
                          requestAnimationFrame(() => el.scrollIntoView({ block: "nearest" }))
                        }
                        setCurrentTime(el.currentTime)
                      }}
                    />
                    <FrameRegion
                      key={drawing ? "draw" : "view"}
                      region={drawing ? null : commentAt?.region ?? activePin?.region}
                      onDraw={drawing ? (region) => {
                        setCommentAt({ start: Math.min(duration, videoRef.current!.currentTime), region })
                        setDrawing(false)
                      } : undefined}
                    />
                  </div>
                </div>
                {comparing && version && (
                  <ReferenceComparison key={version.number} id={id} version={version.number} duration={duration} time={currentTime}
                    editing={editing} onSeek={seconds => {
                      videoRef.current?.pause()
                      setSkipping(false)
                      seek(seconds)
                    }} />
                )}
              </div>
              <CardContent className="@container grid grid-cols-[minmax(0,1fr)] gap-3 p-3">
                {drawing && (
                  <div className="flex items-center justify-between gap-2 text-sm">
                    <div>
                      Обведите деталь на кадре
                      <p className="text-xs text-muted-foreground pointer-coarse:hidden">Стрелки двигают рамку, Shift + стрелки меняют размер. Enter для подтверждения.</p>
                    </div>
                    <Button size="sm" variant="outline" onClick={() => setDrawing(false)}>Отмена</Button>
                  </div>
                )}
                {commentAt && version && (
                  <div hidden={drawing}>
                    <CommentComposer
                      videoId={id}
                      version={version.number}
                      at={commentAt}
                      onRedraw={startDrawing}
                      onDone={(added) => {
                        setCommentAt(null)
                        if (version.number === latest) setFollowLatest(true)
                        if (added) { setSelection(null); refresh(); toast.success("Правка сохранена для перемонтажа") }
                      }}
                    />
                  </div>
                )}
                {!editing && (
                  <div className="flex flex-wrap items-center gap-x-1 gap-y-2 @xl:gap-x-2">
                    <Button size="icon" variant="ghost" onClick={togglePlay} title="Пробел или K" aria-label={playing ? "Пауза" : "Играть"}>{playing ? <Pause /> : <Play />}</Button>
                    <span className="mr-auto text-xs tabular-nums text-muted-foreground @xl:text-sm">{fmtFrame(currentTime)} / {fmtTime(duration)}</span>
                    <Button size="icon" variant="ghost" onClick={toggleMute} title="Звук · M" aria-label={sound.muted ? "Включить звук" : "Выключить звук"}>
                      {sound.muted ? <VolumeX /> : <Volume2 />}
                    </Button>
                    <input type="range" min={0} max={100} step={1} value={volume} aria-label="Громкость" aria-valuetext={volume + "%"}
                      title="Громкость · ↑ ↓" className="h-7 min-w-0 flex-1 cursor-pointer accent-primary @xl:max-w-28"
                      onChange={(e) => changeVolume(e.currentTarget.valueAsNumber)} />
                    <span className="w-9 text-right text-xs text-muted-foreground tabular-nums">{volume}%</span>
                    <Button size="icon" variant="ghost" onClick={() => enterFullscreen(videoRef.current)} aria-label="Во весь экран"><Maximize /></Button>
                    {preview && timeline.data && (
                      <div className="flex w-full gap-2 @xl:ml-2 @xl:w-auto">
                        <Button size="sm" variant="outline" className="flex-1" title="C · Shift + протянуть по шкале или I и O для отрезка" onClick={() => openComment()}>
                          <MessageSquarePlus /> {selection ? "К отрезку" : "К кадру"}
                        </Button>
                        <Button size="sm" className="flex-1" title="Выделить область на кадре · R" onClick={startDrawing}>
                          <Scan /> Область
                        </Button>
                      </div>
                    )}
                  </div>
                )}
                {!editing && preview && timeline.data && <>
                  {activePin && (
                    <div className="flex items-start gap-2 rounded-lg bg-amber-500/10 px-3 py-2 text-sm">
                      <div className="min-w-0 flex-1">
                        <div className="mb-1 text-xs text-muted-foreground">
                          {vname(activePin.ref_version!)} · {activePin.end_seconds == null ? fmtFrame(activePin.at_seconds!) : fmtSpan(activePin.at_seconds!, activePin.end_seconds)}
                          {activePin.version ? ` · отправлено в ${vname(activePin.version)}` : " · ждёт перемонтажа"}
                        </div>
                        <p className="max-h-24 overflow-auto whitespace-pre-wrap [overflow-wrap:anywhere]">{activePin.body}</p>
                        <CommentFiles videoId={id} names={activePin.attachments} />
                      </div>
                      {activePin.version == null && (
                        <Button size="icon-sm" variant="ghost" aria-label="Удалить правку" onClick={() => deleteComment(activePin)}><Trash2 /></Button>
                      )}
                      <Button size="icon-sm" variant="ghost" aria-label="Скрыть правку" onClick={() => setShown(null)}><X /></Button>
                    </div>
                  )}
                  {timeline.data.words.length > 0 && <SpokenLine timeline={timeline.data} currentTime={currentTime} />}
                  <Timeline
                    timeline={timeline.data}
                    currentTime={currentTime}
                    comments={pins}
                    selection={selection}
                    onSelect={setSelection}
                    onSeek={(t) => { videoRef.current?.pause(); seek(t) }}
                    onJump={jump}
                  />
                  {!selection && (
                    <p className="text-xs text-muted-foreground">
                      {timeline.data.overlays.length > 0 && "Нажмите на цветной блок, чтобы выбрать отрезок. "}
                      <span className="pointer-coarse:hidden">Задайте границы клавишами I и O или протяните по шкале с Shift.</span>
                    </p>
                  )}
                  {/* a phone has no Shift or I/O keys: the playhead marks the edges */}
                  <div className="hidden gap-2 pointer-coarse:flex">
                    <Button size="sm" variant="outline" className="flex-1" onClick={() => markEdge("start")}>Начало отрезка</Button>
                    <Button size="sm" variant="outline" className="flex-1" onClick={() => markEdge("end")}>Конец отрезка</Button>
                  </div>
                  {selection && (
                    <div className="flex flex-wrap items-center gap-2 text-xs">
                      <span className="tabular-nums">{fmtSpan(selection.start, selection.end)} · {(selection.end - selection.start).toFixed(1).replace(".", ",")} с</span>
                      <Button size="sm" variant="ghost" className="ml-auto" onClick={() => { videoRef.current?.pause(); seek(selection.start) }}>К началу</Button>
                      <Button size="sm" variant="ghost" onClick={() => { videoRef.current?.pause(); setSelection(null) }}><X /> Снять</Button>
                      <Button size="sm" variant={skipping ? "secondary" : "outline"} disabled={selection.end - selection.start >= duration} onClick={() => {
                        const el = videoRef.current!
                        el.pause()
                        setSkipping(!skipping)
                        seek(!skipping && selection.start === 0 ? selection.end : Math.max(0, selection.start - 1.5))
                        if (!skipping) el.play().catch(() => setSkipping(false))
                      }}>
                        {skipping ? <><RotateCcw /> Вернуть отрезок</> : <><Scissors /> Смотреть без отрезка</>}
                      </Button>
                      {skipping && (
                        <>
                          <Button size="sm" onClick={() => openComment(true)}>Предложить вырезать</Button>
                          <span className="w-full text-muted-foreground">Пропуск только при просмотре. Файлы не меняются.</span>
                        </>
                      )}
                    </div>
                  )}
                </>}
                {!preview && <p className="text-xs text-muted-foreground">Это исходник. Правки к кадру появятся, когда будет готово превью.</p>}
              </CardContent>
            </Card>
          ) : (
            <SourceUpload video={data} onBusy={setUploadingSource} />
          )}

          {version && base && (
            <div className="flex flex-wrap items-center gap-2">
              <span className="mr-auto text-sm text-muted-foreground">
                {fmtTime(version.durationSeconds)} · вырезано {fmtTime(version.removedSeconds)} · {state?.agentLabels[version.agent ?? "none"] ?? version.agent}{version.model ? ` · ${version.model}` : ""}
                {version.usage && version.usage.runs > 0 && <UsageNote usage={version.usage} label="Версия" />}
              </span>
              {hasFinal && <Button size="sm" asChild><a href={`${base}/final.mp4?download`}><Download /> Финал</a></Button>}
              <Button size="sm" variant="outline" asChild><a href={`${base}/preview.mp4?download`}><FileVideo /> Превью{previewP}</a></Button>
              {version.files.includes("cut.mp4") && (timeline.data?.overlays.length ?? 0) > 0 && (
                <Button size="sm" variant="outline" asChild><a href={`${base}/cut.mp4?download`}><FileVideo /> Без графики{previewP}</a></Button>
              )}
              <Button size="sm" variant="ghost" asChild><a href={`${base}/edit.json`} target="_blank" rel="noopener"><FileJson /> edit.json</a></Button>
              {version.agent && version.agent !== "none" && <Button size="sm" variant="ghost" onClick={() => setLogOpen(true)}><ScrollText /> Лог агента</Button>}
              <LogDialog videoId={id} version={version.number} open={logOpen} onOpenChange={setLogOpen} />
              {!hasFinal && (
                <p className="w-full text-xs text-muted-foreground">
                  Превью сжато для проверки.{" "}
                  {data.stage === "accepted"
                    ? running ? "Финал в полном разрешении рендерится, кнопка «Финал» появится здесь." : "Финал этой версии не собран: собирается только принятая версия."
                    : `Файл в полном разрешении появится после «Принять ${vname(version.number)}».`}
                </p>
              )}
            </div>
          )}

          <VideoReference video={data} locked={running || starting} needsAgent={needsAgent} />
          <div className="grid gap-4 max-lg:order-2 md:grid-cols-2">
            <Card>
              <CardHeader><CardTitle className="text-sm">Исходник</CardTitle></CardHeader>
              <CardContent className="flex flex-wrap items-center justify-between gap-2 text-sm">
                {data.sources.length ? <><span className="truncate">{data.sources[0]}</span><SourceUpload video={data} onBusy={setUploadingSource} compact /></> : <span className="text-muted-foreground">Загрузите запись: один файл на ролик.</span>}
              </CardContent>
            </Card>
            <Card>
              <CardHeader><CardTitle className="text-sm">Бриф</CardTitle></CardHeader>
              <CardContent className="grid gap-2">
                <Textarea rows={4} value={brief ?? data.brief} onChange={(e) => setBrief(e.target.value)} placeholder="Пожелания к монтажу этого ролика" />
                {brief !== null && brief !== data.brief && (
                  <div className="flex justify-end">
                    <Button size="sm" onClick={() => patch(`/api/videos/${id}`, { brief }).then(() => { setBrief(null); refresh(); toast.success("Бриф сохранён") }).catch((e: Error) => toast.error(e.message))}>
                      Сохранить бриф
                    </Button>
                  </div>
                )}
              </CardContent>
            </Card>
          </div>
          <Card className="max-lg:order-2">
            <CardHeader><CardTitle className="text-sm">Материалы</CardTitle></CardHeader>
            <CardContent>
              <VideoAssets video={data} />
            </CardContent>
          </Card>
        </div>

        <div className="max-lg:order-1 max-lg:h-[75svh] lg:sticky lg:top-20 lg:h-[calc(100svh-6.5rem)]">
          <VideoChat video={data} onJump={jump} onSent={refresh} />
        </div>
      </div>
    </div>
  )
}

/**
 * Takes the video off the board into the archive, or back. An accepted video gets a
 * labelled button, as that is when it is usually done; any other, an icon.
 */
function ArchiveVideo({ video, running }: { video: VideoDetail; running: boolean }) {
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const call = async (action: "archive" | "unarchive") => {
    await post(`/api/videos/${video.id}/${action}`)
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ["videos"] }),
      queryClient.invalidateQueries({ queryKey: ["video", String(video.id)] }),
    ])
  }
  const unarchive = () => call("unarchive").then(() => toast.success("Ролик вернулся на доску")).catch((e: Error) => toast.error(e.message))
  const archive = async () => {
    try {
      await call("archive")
    } catch (error) {
      toast.error((error as Error).message)
      return
    }
    navigate("/")
    toast.success(`«${video.title}» в архиве`, { action: { label: "Вернуть", onClick: () => { unarchive(); navigate(`/video/${video.id}`) } } })
  }

  if (video.archived_at) return <Button variant="outline" onClick={unarchive}><ArchiveRestore /> Вернуть из архива</Button>
  if (video.stage === "accepted") return <Button variant="outline" disabled={running} onClick={archive}><Archive /> В архив</Button>
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span>
          <Button variant="ghost" size="icon" aria-label="В архив" disabled={running} onClick={archive} className="text-muted-foreground">
            <Archive />
          </Button>
        </span>
      </TooltipTrigger>
      <TooltipContent>{running ? "Сначала остановите монтаж" : "В архив: убрать с доски"}</TooltipContent>
    </Tooltip>
  )
}

/** Deletes the video with every file it has, after the author confirms. */
function DeleteVideo({ video, running }: { video: VideoDetail; running: boolean }) {
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const finals = video.versions.filter((v) => v.files.includes("final.mp4")).length
  const storage = useQuery({ ...storageQuery, enabled: open })
  const size = storage.data?.videos.find((v) => v.id === video.id)?.bytes

  const remove = async () => {
    setBusy(true)
    try {
      await api(`/api/videos/${video.id}`, { method: "DELETE" })
      // Leave the page first: its query would otherwise refetch a video that is gone.
      navigate("/")
      queryClient.removeQueries({ queryKey: ["video", String(video.id)] })
      queryClient.removeQueries({ queryKey: ["storage"] })
      await queryClient.invalidateQueries({ queryKey: ["videos"] })
      toast.success(`Ролик «${video.title}» удалён`)
    } catch (error) {
      toast.error((error as Error).message)
      setBusy(false)
    }
  }

  return (
    <>
      <Tooltip>
        <TooltipTrigger asChild>
          <span>
            <Button variant="ghost" size="icon" aria-label="Удалить ролик" disabled={running} onClick={() => setOpen(true)} className="text-muted-foreground hover:text-destructive">
              <Trash2 />
            </Button>
          </span>
        </TooltipTrigger>
        <TooltipContent>{running ? "Сначала остановите монтаж" : "Удалить ролик"}</TooltipContent>
      </Tooltip>
      <Dialog open={open} onOpenChange={(o) => !busy && setOpen(o)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Удалить «{video.title}»?</DialogTitle>
            <DialogDescription>Это нельзя отменить.</DialogDescription>
          </DialogHeader>
          <div className="grid gap-2 text-sm">
            <p>С сервера Cutroom удалится всё, что относится к ролику:</p>
            <ul className="grid list-disc gap-1 pl-5 text-muted-foreground">
              <li>запись{video.sources.length ? ` (${video.sources.join(", ")})` : ""} и её разбор</li>
              {video.reference && <li>визуальный референс</li>}
              {video.assets.length > 0 && <li>материалы ролика: {video.assets.length}</li>}
              <li>версии: {video.versions.length}{finals ? `, из них с финальным файлом: ${finals}` : ""}</li>
              <li>чат, правки и слова словаря, добавленные только для этого ролика</li>
            </ul>
            {size != null && <p>На диске освободится {fmtBytes(size)}.</p>}
            <p className="text-muted-foreground">Библиотека, общий словарь и настройки останутся. Нужный финал скачайте заранее.</p>
          </div>
          <DialogFooter>
            <Button variant="outline" disabled={busy} onClick={() => setOpen(false)}>Отмена</Button>
            <Button variant="destructive" disabled={busy} onClick={remove}><Trash2 /> {busy ? "Удаляю…" : "Удалить навсегда"}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}

/** "· $1,31 · 1,5 млн токенов" with the breakdown on hover. */
function UsageNote({ usage, label, lead = true }: { usage: Usage; label: string; lead?: boolean }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span className="cursor-default underline decoration-dotted underline-offset-4">{lead ? " · " : ""}{fmtUsage(usage)}</span>
      </TooltipTrigger>
      <TooltipContent className="max-w-xs">
        <div className="grid gap-0.5 text-xs">
          <span className="font-medium">{label}: прогонов агента {usage.runs}</span>
          {usage.subscriptionUsd != null && <span>Из подписки Claude: {fmtUsd(usage.subscriptionUsd)}</span>}
          <span>По ценам API: {usage.costUsd != null ? fmtUsd(usage.costUsd) : "агент их не сообщает"}{usage.unpricedRuns && usage.costUsd != null ? ` (без ${usage.unpricedRuns} прогонов без цены)` : ""}</span>
          <span>Вход {fmtTokens(usage.inputTokens)}, запись в кэш {fmtTokens(usage.cacheWriteTokens)}, чтение кэша {fmtTokens(usage.cacheReadTokens)}</span>
          <span>Выход {fmtTokens(usage.outputTokens)}, из них размышления {fmtTokens(usage.thinkingTokens)}</span>
          <span className="opacity-80">{usage.subscriptionUsd != null ? "Доля подписки: её цена делится на всю работу агента за месяц." : "По подписке цена API — эквивалент, а не списание. Цену подписки можно указать в «Настройки → Расходы»."}</span>
        </div>
      </TooltipContent>
    </Tooltip>
  )
}
