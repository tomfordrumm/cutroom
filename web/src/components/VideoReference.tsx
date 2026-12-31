import { useMutation, useQueryClient } from "@tanstack/react-query"
import { Check, FileVideo, Link2, Plus, Replace, Trash2 } from "lucide-react"
import { useState } from "react"
import { Link } from "react-router-dom"
import { ReferencePicker, UploadStatus } from "@/components/ReferencePicker"
import { Button } from "@/components/ui/button"
import { Card, CardContent } from "@/components/ui/card"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { fmtTime, type VideoDetail } from "@/lib/api"
import { REFERENCE_HINT, referenceError, referenceIssue, saveReference, type ReferenceInput, type UploadStep } from "@/lib/reference"

export function VideoReference({ video, locked, needsAgent }: { video: VideoDetail; locked: boolean; needsAgent: boolean }) {
  const { id, reference } = video
  const client = useQueryClient()
  const [dialog, setDialog] = useState<"pick" | "remove" | null>(null)
  const [input, setInput] = useState<ReferenceInput>(null)
  const [step, setStep] = useState<UploadStep | null>(null)
  const queryKey = ["video", id]
  const change = useMutation({
    mutationKey: ["reference", id],
    networkMode: "always",
    mutationFn: (value: ReferenceInput) => saveReference(id, value, setStep),
    onSuccess: async (reference) => {
      // A video poll started before the upload may still contain the old reference.
      await client.cancelQueries({ queryKey })
      client.setQueryData<VideoDetail>(queryKey, old => old && { ...old, reference })
      setInput(null)
      setDialog(null)
    },
    onSettled: () => {
      setStep(null)
      client.invalidateQueries({ queryKey })
    },
  })
  const remove = dialog === "remove"
  const busy = change.isPending
  const close = () => {
    if (busy) return
    setDialog(null)
    setInput(null)
    change.reset()
  }
  const action = remove ? "Удалить референс" : reference ? "Заменить референс" : "Прикрепить референс"
  const valid = remove || (input !== null && !referenceIssue(input))

  return (
    <Card>
      <CardContent className="grid min-w-0 grid-cols-1 gap-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="flex flex-wrap items-center gap-2 font-medium">
            {video.latest_version && !locked ? "Референс для следующего монтажа" : "Визуальный референс"}
            {reference && <span className="flex items-center gap-1 text-xs text-emerald-700 dark:text-emerald-400"><Check className="size-3.5" /> Готов</span>}
          </h2>
          {!locked && (
            <div className="flex gap-2">
              <Button variant="outline" aria-label={reference ? "Заменить референс" : "Добавить референс"} onClick={() => setDialog("pick")}>
                {reference ? <><Replace /> Заменить</> : <><Plus /> Добавить</>}
              </Button>
              {reference && <Button variant="ghost" aria-label="Удалить референс" onClick={() => setDialog("remove")}><Trash2 /> Удалить</Button>}
            </div>
          )}
        </div>
        {reference ? (
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <span className="flex min-w-0 items-center gap-1.5">
              {reference.kind === "url" ? <Link2 className="size-4 shrink-0" /> : <FileVideo className="size-4 shrink-0" />}
              <span className="truncate" title={reference.name}>{reference.name}</span>
            </span>
            <span className="text-xs text-muted-foreground tabular-nums">{fmtTime(reference.duration, true)} · {reference.width} × {reference.height} · выбрано кадров — {reference.frames}</span>
          </div>
        ) : <p className="text-muted-foreground">Пример темпа, титров и графики для агента. Можно загрузить видео или дать ссылку.</p>}
        {locked ? <p className="text-xs text-muted-foreground">Изменить референс можно после завершения или остановки монтажа.</p>
          : needsAgent ? <p>Для монтажа по референсу <Link className="underline underline-offset-2" to="/settings/agent">подключите агента</Link>.</p>
          : reference && <p className="text-xs text-muted-foreground">{video.latest_version ? "Замена и удаление не меняют раскадровки готовых версий." : "Образец темпа, титров и графики для этого ролика."}</p>}
      </CardContent>
      <Dialog open={!!dialog} onOpenChange={close}>
        <DialogContent className="sm:max-w-md" showCloseButton={!busy}>
          <DialogHeader>
            <DialogTitle className="pr-7">{action}{remove && "?"}</DialogTitle>
            <DialogDescription>
              {remove ? "Следующий монтаж пройдёт без этого примера. Исходник, материалы и готовые версии останутся."
                : `Одно видео до 3 минут и 150 МБ. ${REFERENCE_HINT}`}
            </DialogDescription>
          </DialogHeader>
          <form className="grid min-w-0 grid-cols-1 gap-4" onSubmit={e => {
            e.preventDefault()
            if (!locked && !busy && valid) change.mutate(remove ? null : input)
          }}>
            {!remove && <>
              <ReferencePicker value={input} disabled={busy || locked} onChange={value => { setInput(value); change.reset() }} />
              {reference && <p className="text-xs text-muted-foreground">Прежний референс останется до готовности нового.</p>}
            </>}
            {locked ? <p role="alert">Идёт монтаж. Дождитесь завершения или остановите его.</p>
              : change.error && <p role="alert" className="text-sm text-destructive">{referenceError(change.error)}</p>}
            <DialogFooter>
              {busy && step ? <UploadStatus step={step} /> : <>
                <Button type="button" variant="ghost" disabled={busy} onClick={close}>Отмена</Button>
                <Button type="submit" variant={remove ? "destructive" : "default"} disabled={locked || busy || !valid}>{action}</Button>
              </>}
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </Card>
  )
}
