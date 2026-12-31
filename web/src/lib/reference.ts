import { api, ApiError, post, upload, type AppState, type VisualReference } from "@/lib/api"

export const REFERENCE_HINT = "Агент получит выборку кадров, чтобы оценить темп, титры и графику. Кадры и звук образца в ролик не попадут."

export type ReferenceInput = File | string | null
export type UploadStep = { label: string; percent: number | null }

export function agentReady(state?: AppState) {
  return !!state && state.agent !== "none" && state.agentStatus[state.agent]
}

export function referenceIssue(input: ReferenceInput) {
  if (typeof input === "string") {
    try {
      const url = new URL(input.trim())
      if (url.protocol === "https:" && !url.port && !url.username && !url.password) return null
    } catch { /* The same hint covers an incomplete URL. */ }
    return "Укажите публичную HTTPS-ссылку без логина, пароля и нестандартного порта."
  } else if (input) {
    if (!input.size) return "Файл пуст. Выберите другое видео."
    if (input.size > 150 * 1024 ** 2) return "Файл больше 150 МБ. Выберите видео поменьше."
    if (!/\.(mp4|mov|m4v|webm|mkv|avi)$/i.test(input.name)) return "Выберите видео в формате MP4, MOV, M4V, WebM, MKV или AVI."
  }
  return null
}

type Result = { reference: VisualReference | null }

/** Only a completed analysis, never 100% of the upload, makes the reference ready. */
export async function saveReference(id: number, input: ReferenceInput, progress: (step: UploadStep) => void) {
  const path = `/api/videos/${id}/reference`
  if (input === null) {
    progress({ label: "Удаляю референс", percent: null })
    const result = await api<Result>(path, { method: "DELETE" })
    if (result.reference !== null) throw new Error("Сервер не подтвердил удаление референса.")
    return null
  }
  let result: Result
  if (typeof input === "string") {
    progress({ label: "Загружаю и анализирую видео по ссылке", percent: null })
    result = await post<Result>(path, { url: input.trim() })
  } else {
    progress({ label: "Загружаю референс", percent: 0 })
    result = await upload<Result>(`${path}?name=${encodeURIComponent(input.name)}`, input, percent =>
      progress(percent < 100 ? { label: "Загружаю референс", percent } : { label: "Анализирую референс", percent: null }))
  }
  if (!result.reference?.frames) throw new Error("Сервер не подтвердил готовность референса.")
  return result.reference
}

export function referenceError(error: unknown) {
  if (error instanceof ApiError && error.status === 413) return "Файл слишком большой. Попробуйте загрузить короткий фрагмент."
  return error instanceof TypeError ? "Нет связи с сервером. Проверьте подключение и повторите попытку." : (error as Error).message
}
