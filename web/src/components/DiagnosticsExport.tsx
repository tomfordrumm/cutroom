import { useQuery } from "@tanstack/react-query"
import { Download, Loader2 } from "lucide-react"
import { useState } from "react"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import { api, fmtDate, STAGE_LABEL, type Video } from "@/lib/api"

/** One archive with agent logs, answers, revisions and failed jobs, to send to whoever improves Cutroom. */
export function DiagnosticsExport() {
  const { data } = useQuery({ queryKey: ["videos"], queryFn: () => api<{ videos: Video[] }>("/api/videos") })
  // null: every video; a set: only those.
  const [picked, setPicked] = useState<Set<number> | null>(null)
  const [busy, setBusy] = useState(false)
  if (!data) return null
  const videos = data.videos
  const chosen = (id: number) => picked === null || picked.has(id)
  const count = picked === null ? videos.length : picked.size

  const toggle = (id: number) => {
    const next = new Set(picked ?? videos.map((v) => v.id))
    if (next.has(id)) next.delete(id)
    else next.add(id)
    setPicked(next.size === videos.length ? null : next)
  }

  const download = async () => {
    setBusy(true)
    try {
      const query = picked === null ? "" : `?videos=${[...picked].join(",")}`
      const res = await fetch(`/api/diagnostics${query}`)
      if (!res.ok) {
        const body = await res.json().catch(() => null)
        throw new Error(body?.error ?? `Ошибка ${res.status}`)
      }
      const name = /filename\*=UTF-8''([^;]+)/.exec(res.headers.get("content-disposition") ?? "")?.[1]
      const url = URL.createObjectURL(await res.blob())
      const link = Object.assign(document.createElement("a"), { href: url, download: name ? decodeURIComponent(name) : "cutroom-diagnostics.tar.gz" })
      link.click()
      setTimeout(() => URL.revokeObjectURL(url), 1000)
    } catch (error) {
      toast.error((error as Error).message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="grid gap-4">
      <div className="grid gap-2 text-sm text-muted-foreground sm:grid-cols-2">
        <div className="grid content-start gap-1 rounded-lg border p-3">
          <span className="font-medium text-foreground">В архиве</span>
          <span>Лог агента по каждой версии, что он получил и что ответил, проверки раскладки, бриф, правки из чата, ошибки монтажа, токены, расшифровка речи, настройки и профиль вкуса.</span>
        </div>
        <div className="grid content-start gap-1 rounded-lg border p-3">
          <span className="font-medium text-foreground">Остаётся на сервере</span>
          <span>Видео, звук, картинки и кадры, файлы библиотеки, вход агента в подписку, токен Telegram-бота и пароль. Строки, похожие на ключи, заменяются на «[скрыто]».</span>
        </div>
      </div>

      {videos.length === 0 ? (
        <p className="text-sm text-muted-foreground">Роликов пока нет: в архив попадут только настройки и профиль вкуса.</p>
      ) : (
        <div className="grid gap-2">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-sm font-medium">Ролики</h3>
            <button type="button" className="text-sm text-muted-foreground hover:text-foreground" onClick={() => setPicked(picked === null ? new Set() : null)}>
              {picked === null ? "Снять все" : "Выбрать все"}
            </button>
          </div>
          <div className="max-h-80 overflow-y-auto rounded-lg border">
            {videos.map((v) => (
              <label key={v.id} className="flex cursor-pointer items-center gap-3 border-t px-3 py-2 text-sm first:border-t-0 hover:bg-muted/50">
                <input type="checkbox" className="size-4 accent-primary" checked={chosen(v.id)} onChange={() => toggle(v.id)} />
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-medium">{v.title}</span>
                  <span className="block text-xs text-muted-foreground">
                    {STAGE_LABEL[v.stage]} · {v.latest_version ? `версий ${v.latest_version}` : "без версий"}
                    {v.job?.status === "failed" ? " · монтаж не удался" : ""} · {fmtDate(v.updated_at)}
                  </span>
                </span>
              </label>
            ))}
          </div>
        </div>
      )}

      <div className="flex flex-wrap items-center gap-3">
        <Button onClick={download} disabled={busy || (videos.length > 0 && count === 0)}>
          {busy ? <Loader2 className="animate-spin" /> : <Download />}
          {busy ? "Собираю архив…" : count === videos.length ? "Скачать архив" : `Скачать архив: роликов ${count}`}
        </Button>
        <span className="text-sm text-muted-foreground">.tar.gz, обычно несколько мегабайт. Перед отправкой его можно распаковать и посмотреть.</span>
      </div>
    </div>
  )
}
