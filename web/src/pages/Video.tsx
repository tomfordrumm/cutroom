import { useQuery, useQueryClient } from "@tanstack/react-query"
import {
  Archive, ArchiveRestore, ArrowLeft, Check, Download, FileJson, FileVideo, Maximize, MessageSquarePlus, Paperclip, Pause, Play, RotateCcw, ScrollText, Square,
  Trash2, Upload, Volume2, VolumeX, Wand2, X,
} from "lucide-react"
import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { Link, useNavigate, useParams } from "react-router-dom"
import { toast } from "sonner"
import { useAppState } from "@/App"
import { PickedFiles } from "@/components/CommentFiles"
import { MEDIA_ACCEPT } from "@/components/MediaFiles"
import { storageQuery } from "@/components/StorageSettings"
import { SpokenLine, Timeline } from "@/components/Timeline"
import { VideoAssets } from "@/components/VideoAssets"
import { VideoChat } from "@/components/VideoChat"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Popover, PopoverAnchor, PopoverContent } from "@/components/ui/popover"
import { Progress } from "@/components/ui/progress"
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { Textarea } from "@/components/ui/textarea"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import {
  api, fmtBytes, fmtSpan, fmtTime, fmtTokens, fmtUsage, fmtUsd, isActive, patch, post, STAGE_LABEL, upload, vname, type Message, type Range, type Timeline as TimelineData, type Usage, type VideoDetail,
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

function SourceUpload({ video, compact = false }: { video: VideoDetail; compact?: boolean }) {
  const input = useRef<HTMLInputElement>(null)
  const [progress, setProgress] = useState<number | null>(null)
  const [over, setOver] = useState(false)
  const queryClient = useQueryClient()
  const send = async (file: File) => {
    setProgress(0)
    try {
      await upload(`/api/videos/${video.id}/sources?name=${encodeURIComponent(file.name)}`, file, setProgress)
      await queryClient.invalidateQueries({ queryKey: ["video", video.id] })
    } catch (error) {
      toast.error((error as Error).message)
    } finally {
      setProgress(null)
    }
  }
  const picker = <input ref={input} type="file" accept="video/*" hidden onChange={(e) => e.target.files?.[0] && send(e.target.files[0])} />
  if (compact) {
    return (
      <>
        {picker}
        <Button size="sm" variant="outline" disabled={progress !== null} onClick={() => input.current?.click()}>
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

/**
 * Popover for a comment pinned to one moment or a stretch of a version, with
 * files to put there. Enter adds it, Shift+Enter is a new line. Files go to the
 * video's materials when the comment is added, not when they are picked.
 */
function CommentComposer({ videoId, version, at, onDone }: { videoId: number; version: number; at: { start: number; end?: number }; onDone: (added: boolean) => void }) {
  const [text, setText] = useState("")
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
      await post(`/api/videos/${videoId}/messages`, { body: text, refVersion: version, atSeconds: at.start, endSeconds: at.end ?? null, attachments })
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
        Правка {at.end != null ? "к отрезку" : "к"} <span className="font-medium text-foreground tabular-nums">{fmtSpan(at.start, at.end)}</span>
        {at.end != null && <span className="tabular-nums"> ({(at.end - at.start).toFixed(1).replace(".", ",")} с)</span>} · {vname(version)}
      </div>
      <Textarea
        autoFocus
        rows={3}
        value={text}
        onChange={(e) => setText(e.target.value)}
        onPaste={(e) => { const pasted = [...e.clipboardData.files]; if (pasted.length) { e.preventDefault(); pick(pasted) } }}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); add() }
          if (e.key === "Escape") onDone(false)
        }}
        placeholder={files.length ? "Что сделать с этим файлом здесь?" : at.end != null ? "Что поправить на этом отрезке?" : "Что поправить в этом месте?"}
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
  const queryClient = useQueryClient()
  const { data: state } = useAppState()
  const video = useQuery({ queryKey: ["video", id], queryFn: () => api<VideoDetail>(`/api/videos/${id}`), refetchInterval: 2000 })
  const data = video.data

  const [selected, setSelected] = useState<number | null>(null)
  const [followLatest, setFollowLatest] = useState(true)
  const [playing, setPlaying] = useState(false)
  const [muted, setMuted] = useState(false)
  const [currentTime, setCurrentTime] = useState(0)
  const [commentAt, setCommentAt] = useState<{ start: number; end?: number } | null>(null)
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
  const setSelection = useCallback((range: Range | null) => setMarked(range && { ...range, version: versionNumber }), [versionNumber])
  const timeline = useQuery({
    queryKey: ["timeline", id, versionNumber],
    queryFn: () => api<TimelineData>(`/api/videos/${id}/versions/${versionNumber}/timeline`),
    enabled: versionNumber != null,
    staleTime: Infinity,
  })

  // Smooth playhead while playing; `timeupdate` alone fires only ~4 times a second.
  useEffect(() => {
    if (!playing) return
    let frame = 0
    const tick = () => {
      if (videoRef.current) setCurrentTime(videoRef.current.currentTime)
      frame = requestAnimationFrame(tick)
    }
    frame = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(frame)
  }, [playing])

  const seek = useCallback((t: number) => {
    if (!videoRef.current) return
    videoRef.current.currentTime = t
    setCurrentTime(t)
  }, [])
  const togglePlay = useCallback(() => {
    const el = videoRef.current
    if (!el) return
    if (el.paused) el.play()
    else el.pause()
  }, [])
  const openComment = useCallback(() => {
    if (versionNumber == null) return
    videoRef.current?.pause()
    setCommentAt(selection ? { start: selection.start, end: selection.end } : { start: Math.round((videoRef.current?.currentTime ?? 0) * 10) / 10 })
  }, [versionNumber, selection])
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
  const jump = useCallback((v: number, at: number) => {
    if (v === versionNumber) seek(at)
    else {
      pendingSeek.current = at
      setFollowLatest(v === latest)
      setSelected(v)
    }
  }, [versionNumber, latest, seek])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (typingTarget(e.target) || e.metaKey || e.ctrlKey || e.altKey) return
      const el = videoRef.current
      if (!el) return
      if (e.key === " " || e.key === "k" || e.key === "л") { e.preventDefault(); togglePlay() }
      else if (e.key === "ArrowLeft") { e.preventDefault(); seek(Math.max(0, el.currentTime - (e.shiftKey ? 5 : 1))) }
      else if (e.key === "ArrowRight") { e.preventDefault(); seek(Math.min(el.duration || 0, el.currentTime + (e.shiftKey ? 5 : 1))) }
      else if (e.key === "c" || e.key === "с") { e.preventDefault(); openComment() }
      else if (e.key === "i" || e.key === "ш") { e.preventDefault(); markEdge("start") }
      else if (e.key === "o" || e.key === "щ") { e.preventDefault(); markEdge("end") }
      else if (e.key === "Escape") setSelection(null)
    }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [togglePlay, seek, openComment, markEdge, setSelection])

  if (!data) return null
  const refresh = () => queryClient.invalidateQueries({ queryKey: ["video", id] })
  const act = (path: string) => post(`/api/videos/${id}/${path}`).then(refresh).catch((e: Error) => toast.error(e.message))
  const running = isActive(data.job)
  const base = version ? `/media/videos/${id}/versions/${version.number}` : null
  const src = version?.files.includes("preview.mp4") ? `${base}/preview.mp4` : data.sources[0] ? `/media/videos/${id}/sources/${encodeURIComponent(data.sources[0])}` : null
  const pins = data.messages.filter((m) => m.role === "user" && m.ref_version === versionNumber && m.at_seconds != null)
  const pendingPins = data.messages.filter((m) => m.role === "user" && m.version == null && m.at_seconds != null).length
  const deleteComment = (m: Message) =>
    api(`/api/videos/${id}/messages/${m.id}`, { method: "DELETE" }).then(refresh).catch((e: Error) => toast.error(e.message))
  const duration = timeline.data?.duration ?? videoRef.current?.duration ?? 0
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
                <Button variant={latest ? "outline" : "default"} disabled={!data.sources.length} onClick={() => act("edit")}>
                  <Wand2 /> {latest ? "Перемонтировать" : "Отправить в монтаж"}
                </Button>
              )}
              {data.stage === "review" && latest && <Button onClick={() => act("accept")}><Check /> Принять {vname(latest)}</Button>}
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
            <Tabs value={String(versionNumber)} onValueChange={(v) => { const n = Number(v); setSelected(n); setFollowLatest(n === latest) }}>
              <TabsList>
                {data.versions.map((v) => (
                  <TabsTrigger key={v.number} value={String(v.number)} className="tabular-nums">
                    {vname(v.number)}{v.number === data.accepted_version && <Check className="size-3.5 text-emerald-500" />}
                  </TabsTrigger>
                ))}
              </TabsList>
            </Tabs>
          )}

          {src ? (
            <Card className="gap-0 overflow-hidden py-0">
              <div className="relative bg-black">
                <video
                  key={src}
                  ref={videoRef}
                  src={src}
                  muted={muted}
                  playsInline
                  preload="metadata"
                  className="mx-auto block max-h-[58vh] w-full cursor-pointer object-contain"
                  onClick={togglePlay}
                  onPlay={() => setPlaying(true)}
                  onPause={() => { setPlaying(false); setCurrentTime(videoRef.current?.currentTime ?? 0) }}
                  onTimeUpdate={() => !playing && setCurrentTime(videoRef.current?.currentTime ?? 0)}
                  onLoadedMetadata={() => {
                    if (pendingSeek.current != null) { seek(pendingSeek.current); pendingSeek.current = null }
                    else setCurrentTime(0)
                  }}
                />
              </div>
              <CardContent className="grid grid-cols-[minmax(0,1fr)] gap-3 p-3">
                {/* fixed widths: the row must not shift while the time and words change; it fits a 375 px phone */}
                <div className="flex items-center gap-1 sm:gap-2">
                  <Button size="icon" variant="ghost" className="shrink-0" onClick={togglePlay} aria-label={playing ? "Пауза" : "Играть"}>{playing ? <Pause /> : <Play />}</Button>
                  <span className="w-[5.75rem] shrink-0 text-xs tabular-nums text-muted-foreground sm:w-[6.75rem] sm:text-sm">{fmtTime(currentTime, true)} / {fmtTime(duration)}</span>
                  <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">
                    {pendingPins ? `${pendingPins} правок ждут перемонтажа` : ""}
                  </span>
                  {version && (
                    <Popover open={commentAt !== null} onOpenChange={(open) => !open && setCommentAt(null)}>
                      <Tooltip>
                        <TooltipTrigger asChild>
                          <PopoverAnchor asChild>
                            <Button size="sm" className="shrink-0" onClick={openComment}><MessageSquarePlus /> {selection ? "К отрезку" : <><span className="sm:hidden">Правка</span><span className="max-sm:hidden">Комментарий</span></>}</Button>
                          </PopoverAnchor>
                        </TooltipTrigger>
                        <TooltipContent className="max-w-64">
                          {selection ? "Правка ко всему выделенному отрезку" : "Правка к текущей секунде"} · клавиша C.
                          Отрезок: Shift + протянуть по таймлайну или клавиши I и O
                        </TooltipContent>
                      </Tooltip>
                      <PopoverContent align="end" className="w-80" onOpenAutoFocus={(e) => e.preventDefault()}>
                        {commentAt !== null && (
                          <CommentComposer
                            key={`${commentAt.start}-${commentAt.end ?? ""}`}
                            videoId={id}
                            version={version.number}
                            at={commentAt}
                            onDone={(added) => {
                              setCommentAt(null)
                              if (added) { setSelection(null); refresh(); toast.success("Правка добавлена на таймлайн") }
                            }}
                          />
                        )}
                      </PopoverContent>
                    </Popover>
                  )}
                  <Button size="icon" variant="ghost" className="shrink-0" onClick={() => setMuted((m) => !m)} aria-label="Звук">{muted ? <VolumeX /> : <Volume2 />}</Button>
                  <Button size="icon" variant="ghost" className="shrink-0" onClick={() => enterFullscreen(videoRef.current)} aria-label="Во весь экран"><Maximize /></Button>
                </div>
                {timeline.data && <SpokenLine timeline={timeline.data} currentTime={currentTime} />}
                {timeline.data && (
                  <Timeline
                    videoId={id}
                    timeline={timeline.data}
                    currentTime={currentTime}
                    comments={pins}
                    selection={selection}
                    onSelect={setSelection}
                    onSeek={seek}
                    onDelete={deleteComment}
                  />
                )}
                {/* a phone has no Shift or I/O keys: the playhead marks the edges */}
                {version && timeline.data && (
                  <div className="hidden gap-2 pointer-coarse:flex">
                    <Button size="sm" variant="outline" className="flex-1" onClick={() => markEdge("start")}>Начало отрезка</Button>
                    <Button size="sm" variant="outline" className="flex-1" onClick={() => markEdge("end")}>Конец отрезка</Button>
                  </div>
                )}
                {selection && (
                  <div className="flex items-center gap-2 text-xs text-muted-foreground">
                    <span className="size-2 shrink-0 rounded-full bg-amber-500" />
                    <span>Отрезок <span className="font-medium text-foreground tabular-nums">{fmtSpan(selection.start, selection.end)}</span> · {(selection.end - selection.start).toFixed(1).replace(".", ",")} с</span>
                    <Button size="sm" variant="ghost" className="ml-auto h-6 px-2 text-xs" onClick={() => seek(selection.start)}>К началу</Button>
                    <Button size="sm" variant="ghost" className="h-6 px-2 text-xs" onClick={() => setSelection(null)}><X /> Снять</Button>
                  </div>
                )}
                {!version && <p className="text-xs text-muted-foreground">Это исходник. Таймлайн и комментарии к секунде появятся у первой версии.</p>}
              </CardContent>
            </Card>
          ) : (
            <SourceUpload video={data} />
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

          <div className="grid gap-4 max-lg:order-2 md:grid-cols-2">
            <Card>
              <CardHeader><CardTitle className="text-sm">Исходник</CardTitle></CardHeader>
              <CardContent className="flex flex-wrap items-center justify-between gap-2 text-sm">
                {data.sources.length ? <><span className="truncate">{data.sources[0]}</span><SourceUpload video={data} compact /></> : <span className="text-muted-foreground">Загрузите запись: один файл на ролик.</span>}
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
