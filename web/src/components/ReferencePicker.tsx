import { FileVideo, Link2, LoaderCircle, Upload, X } from "lucide-react"
import { useLayoutEffect, useRef } from "react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Progress } from "@/components/ui/progress"
import { fmtBytes } from "@/lib/api"
import { referenceIssue, type ReferenceInput, type UploadStep } from "@/lib/reference"

export function UploadStatus({ step }: { step: UploadStep }) {
  return (
    <div role="status" className="grid gap-1.5 text-sm text-muted-foreground">
      <span className="flex items-center gap-2">
        {step.percent == null && <LoaderCircle className="size-4 shrink-0 animate-spin" />}
        {step.label}{step.percent != null ? ` · ${step.percent}%` : "…"}
      </span>
      {step.percent != null && <Progress aria-label={step.label} value={step.percent} />}
    </div>
  )
}

export function ReferencePicker({ value, onChange, disabled }: {
  value: ReferenceInput; onChange: (input: ReferenceInput) => void; disabled: boolean
}) {
  const picker = useRef<HTMLInputElement>(null)
  const fields = useRef<HTMLDivElement>(null)
  const file = value instanceof File ? value : null
  const issue = referenceIssue(value)
  const link = typeof value === "string"
  useLayoutEffect(() => {
    if (file || link) fields.current?.scrollIntoView({ block: "nearest" })
  }, [file, link])
  return (
    <div ref={fields} className="grid min-w-0 grid-cols-1 gap-2">
      <div className="flex flex-wrap gap-2">
        <input ref={picker} type="file" hidden disabled={disabled} accept=".mp4,.mov,.m4v,.mkv,.webm,.avi" onChange={e => {
          const file = e.target.files?.[0]
          if (file) onChange(file)
          e.target.value = ""
        }} />
        <Button type="button" variant="outline" disabled={disabled} onClick={() => picker.current?.click()}>
          <Upload className="max-[360px]:hidden" /> {file ? "Другой файл" : "Выбрать файл"}
        </Button>
        {!link && <Button type="button" variant="outline" disabled={disabled} onClick={() => onChange("")}><Link2 className="max-[360px]:hidden" /> По ссылке</Button>}
        {link && <Button type="button" variant="ghost" disabled={disabled} onClick={() => onChange(null)}><X /> Убрать</Button>}
      </div>
      {link ? (
        <>
          <Input autoFocus type="url" aria-label="Ссылка на референс" autoComplete="off" spellCheck={false} placeholder="https://…" disabled={disabled} value={value}
            onChange={e => onChange(e.target.value)} />
          <p className="text-xs text-muted-foreground">Прямая HTTPS-ссылка или публичный ролик в Instagram. Даже открытый ролик может быть недоступен. Тогда загрузите файл.</p>
        </>
      ) : value && (
        <div className="flex min-w-0 items-center gap-2 rounded-lg bg-muted px-2 py-1 text-sm">
          <FileVideo className="size-4 shrink-0" />
          <span className="truncate" title={value.name}>{value.name}</span>
          <span className="ml-auto shrink-0 text-xs text-muted-foreground">{fmtBytes(value.size)}</span>
          <Button type="button" variant="ghost" size="icon-sm" aria-label="Убрать выбранный файл" disabled={disabled} onClick={() => onChange(null)}><X /></Button>
        </div>
      )}
      {issue && value !== "" && <p role="alert" className="text-sm text-destructive">{issue}</p>}
    </div>
  )
}
