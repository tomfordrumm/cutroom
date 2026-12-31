import { useQuery } from "@tanstack/react-query"
import { ChevronLeft, ChevronRight } from "lucide-react"
import { useLayoutEffect, useRef, useState } from "react"
import { Button } from "@/components/ui/button"
import { api, fmtFrame, vname } from "@/lib/api"

type Frame = { t: number; x: number; y: number; w: number; h: number }
type Storyboard = { duration: number; frames: Frame[] }

async function loadStoryboard(id: number, version: number) {
  const path = `/videos/${id}/versions/${version}/reference`
  const { frames, duration } = await api<Storyboard>(`/api${path}`)
  const sheet = new Image()
  sheet.src = `/media${path}.jpg`
  await sheet.decode()
  if (!(duration > 0) || !frames.length || frames.some(({ t, x, y, w, h }) =>
    !(t >= 0 && t <= duration && x >= 0 && y >= 0 && w > 0 && h > 0 && x + w <= sheet.naturalWidth && y + h <= sheet.naturalHeight)
  )) throw new Error("Повреждена раскадровка")
  return { frames, duration, sheet }
}

type Props = {
  id: number
  version: number
  duration: number
  time: number
  editing: boolean
  onSeek: (seconds: number) => void
}

/** The preview stays mounted. Only the version's own sampled frames are shown alongside it. */
export function ReferenceComparison({ id, version, duration, time, editing, onSeek }: Props) {
  const query = useQuery({
    queryKey: ["storyboard", id, version],
    queryFn: () => loadStoryboard(id, version),
    staleTime: Infinity,
    retry: false,
  })
  const canvas = useRef<HTMLCanvasElement>(null)
  // null follows the player; a fixed index lets the author scrub either side independently.
  const [fixed, setFixed] = useState<number | null>(null)
  const data = query.data
  const fraction = duration > 0 ? Math.min(time / duration, 1) : 0
  const target = data ? fraction * data.duration : 0
  const index = fixed ?? data?.frames.reduce((nearest, frame, i, frames) =>
    Math.abs(frame.t - target) < Math.abs(frames[nearest].t - target) ? i : nearest, 0) ?? 0
  const frame = data?.frames[index]

  useLayoutEffect(() => {
    if (!data || !frame || !canvas.current) return
    const { x, y, w, h } = frame
    canvas.current.getContext("2d")?.drawImage(data.sheet, x, y, w, h, 0, 0, w, h)
  }, [data, frame])

  if (!data || !frame) return (
    <div className="grid min-w-0 place-content-center gap-2 p-3 text-center text-xs text-muted-foreground" role="status">
      {query.isFetching ? "Загружаю раскадровку…" : <>
        Не удалось загрузить раскадровку {vname(version)}.
        <Button size="sm" variant="outline" onClick={() => query.refetch()}>Повторить</Button>
      </>}
    </div>
  )
  const last = data.frames.length - 1
  const linked = fixed === null
  const locked = linked && (editing || !duration)
  const move = (i: number) => {
    if (linked) onSeek(data.frames[i].t / data.duration * duration)
    else setFixed(i)
  }
  return (
    <>
      <div className="grid min-w-0 place-items-center bg-black">
        <canvas ref={canvas} width={frame.w} height={frame.h} className="max-h-[45svh] w-full object-contain"
          aria-label={`Референс ${vname(version)}, кадр ${index + 1} из ${last + 1}, ${fmtFrame(frame.t)}`} />
      </div>
      <div className="col-span-2 grid min-w-0 gap-1 border-b bg-muted/40 p-3 text-xs">
        <div className="flex flex-wrap items-center justify-between gap-1 tabular-nums">
          <span className="font-medium">Референс · кадр {index + 1} из {last + 1}</span>
          <span>{fmtFrame(frame.t)} / {fmtFrame(data.duration)}</span>
        </div>
        <div className="flex items-center gap-2">
          <Button size="icon" variant="outline" disabled={locked || index === 0} onClick={() => move(index - 1)} aria-label="Предыдущий кадр референса"><ChevronLeft /></Button>
          <input type="range" min={0} max={last} value={index} className="h-8 min-w-0 flex-1 cursor-pointer accent-primary"
            aria-label="Кадр раскадровки" aria-valuetext={`Кадр ${index + 1}, ${fmtFrame(frame.t)}`} disabled={locked || last === 0}
            onChange={event => move(event.currentTarget.valueAsNumber)} />
          <Button size="icon" variant="outline" disabled={locked || index === last} onClick={() => move(index + 1)} aria-label="Следующий кадр референса"><ChevronRight /></Button>
        </div>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <label className="flex items-center gap-2 py-1 font-medium">
            <input type="checkbox" className="size-4 accent-primary" checked={linked} onChange={event => setFixed(event.target.checked ? null : index)} />
            Связать по позиции
          </label>
          <span className="text-muted-foreground tabular-nums">{linked ? `${Math.round(fraction * 100)}% превью → ближайший кадр к ${fmtFrame(target)} в референсе.` : "Меняйте кадр и смотрите превью независимо."}</span>
        </div>
      </div>
    </>
  )
}
