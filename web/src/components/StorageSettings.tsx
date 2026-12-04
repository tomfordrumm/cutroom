import { useQuery, useQueryClient } from "@tanstack/react-query"
import { RefreshCw } from "lucide-react"
import { useState } from "react"
import { Link } from "react-router-dom"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Button } from "@/components/ui/button"
import { api, fmtBytes, fmtDate, STAGE_LABEL, type Storage } from "@/lib/api"
import { cn } from "@/lib/utils"

export const storageQuery = { queryKey: ["storage"], queryFn: () => api<Storage>("/api/storage"), staleTime: 30_000 }

/** Free space on the server and what takes it, video by video. */
export function StorageSettings() {
  const { data, isLoading, error } = useQuery(storageQuery)
  const queryClient = useQueryClient()
  const [refreshing, setRefreshing] = useState(false)

  const refresh = async () => {
    setRefreshing(true)
    try {
      queryClient.setQueryData(["storage"], await api<Storage>("/api/storage?fresh=1"))
    } finally {
      setRefreshing(false)
    }
  }

  if (isLoading) return <p className="text-sm text-muted-foreground">Считаю, что занимает место…</p>
  if (error || !data) return <p className="text-sm text-destructive">Не удалось посчитать место: {(error as Error)?.message ?? "нет ответа"}</p>
  const { disk, totals, videos } = data

  // Everything on the disk that is not Cutroom's: the system, Docker images, other programs.
  const used = disk ? disk.total - disk.free : totals.cutroom
  const outside = Math.max(0, used - totals.cutroom)
  const segments = [
    { key: "videos", label: "Ролики", bytes: totals.videos, className: "bg-primary" },
    { key: "library", label: "Библиотека", bytes: totals.library, className: "bg-primary/55" },
    { key: "system", label: "Модели и программы Cutroom", bytes: totals.system, className: "bg-primary/30" },
    { key: "outside", label: "Система и Docker", bytes: outside, className: "bg-muted-foreground/35" },
  ]
  const scale = disk?.total || used || 1

  return (
    <div className="grid gap-6">
      {disk?.low && (
        <Alert variant="destructive">
          <AlertTitle>Место заканчивается</AlertTitle>
          <AlertDescription>
            Свободно {fmtBytes(disk.free)}. Когда диск заполнится, монтаж и рендер начнут падать. Удалите ролики, которые больше не нужны.
          </AlertDescription>
        </Alert>
      )}

      <div className="grid gap-3">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          {disk ? (
            <p className="text-sm">
              <span className="text-2xl font-semibold tabular-nums">{fmtBytes(disk.free)}</span>
              <span className="text-muted-foreground"> свободно из {fmtBytes(disk.total)}</span>
            </p>
          ) : (
            <p className="text-sm text-muted-foreground">Размер диска узнать не удалось. Cutroom занимает {fmtBytes(totals.cutroom)}.</p>
          )}
          <Button variant="ghost" size="sm" onClick={refresh} disabled={refreshing} className="text-muted-foreground">
            <RefreshCw className={cn(refreshing && "animate-spin")} /> Пересчитать
          </Button>
        </div>
        <div className="flex h-3 w-full gap-px overflow-hidden rounded-full bg-muted" role="img" aria-label={disk ? `Занято ${fmtBytes(used)} из ${fmtBytes(disk.total)}` : undefined}>
          {segments.map((s) => s.bytes > 0 && (
            <div key={s.key} className={s.className} style={{ width: `${(s.bytes / scale) * 100}%` }} title={`${s.label}: ${fmtBytes(s.bytes)}`} />
          ))}
        </div>
        <ul className="flex flex-wrap gap-x-5 gap-y-1.5 text-xs text-muted-foreground">
          {segments.map((s) => (
            <li key={s.key} className="flex items-center gap-1.5">
              <span className={cn("size-2.5 rounded-sm", s.className)} />
              {s.label} <span className="tabular-nums text-foreground">{fmtBytes(s.bytes)}</span>
            </li>
          ))}
          {disk && (
            <li className="flex items-center gap-1.5">
              <span className="size-2.5 rounded-sm border bg-muted" />
              Свободно <span className="tabular-nums text-foreground">{fmtBytes(disk.free)}</span>
            </li>
          )}
        </ul>
      </div>

      <div className="grid gap-2">
        <h3 className="text-sm font-medium">Ролики по размеру</h3>
        {videos.length === 0 ? (
          <p className="text-sm text-muted-foreground">Роликов пока нет.</p>
        ) : (
          <div className="overflow-x-auto rounded-lg border">
            <table className="w-full min-w-[560px] text-sm">
              <thead className="bg-muted/50 text-left text-xs text-muted-foreground">
                <tr>
                  <th className="px-3 py-2 font-medium">Ролик</th>
                  <th className="whitespace-nowrap px-3 py-2 text-right font-medium">Запись</th>
                  <th className="whitespace-nowrap px-3 py-2 text-right font-medium">Материалы</th>
                  <th className="whitespace-nowrap px-3 py-2 text-right font-medium">Версии</th>
                  <th className="whitespace-nowrap px-3 py-2 text-right font-medium">Всего</th>
                </tr>
              </thead>
              <tbody>
                {videos.map((v) => (
                  <tr key={v.id} className="border-t">
                    <td className="px-3 py-2">
                      {v.title ? <Link to={`/video/${v.id}`} className="font-medium hover:underline">{v.title}</Link> : <span className="text-muted-foreground">Папка ролика {v.id} без записи в базе</span>}
                      {v.stage && <div className="text-xs text-muted-foreground">{STAGE_LABEL[v.stage]}{v.archived ? " · в архиве" : ""}</div>}
                    </td>
                    <td className="whitespace-nowrap px-3 py-2 text-right tabular-nums text-muted-foreground">{fmtBytes(v.parts.sources)}</td>
                    <td className="whitespace-nowrap px-3 py-2 text-right tabular-nums text-muted-foreground">{v.parts.assets ? fmtBytes(v.parts.assets) : "—"}</td>
                    <td className="whitespace-nowrap px-3 py-2 text-right tabular-nums text-muted-foreground">{v.parts.versions + v.parts.other ? fmtBytes(v.parts.versions + v.parts.other) : "—"}</td>
                    <td className="whitespace-nowrap px-3 py-2 text-right font-medium tabular-nums">{fmtBytes(v.bytes)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <p className="text-sm text-muted-foreground">
        Удалить ролик можно на его странице, кнопкой с корзиной: уйдут запись, материалы и все версии с превью и финалами, место освободится сразу. Архив прячет ролик с доски, но файлы оставляет. Файл, который используют несколько версий, хранится один раз и посчитан там, где встретился первым. Посчитано {fmtDate(data.measuredAt)}.
      </p>
    </div>
  )
}
