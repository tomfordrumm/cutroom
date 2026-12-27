import { useQuery, useQueryClient } from "@tanstack/react-query"
import { useState } from "react"
import { Link } from "react-router-dom"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { api, fmtDate, fmtTokens, fmtUsd, put, STAGE_LABEL, usageUsd, type Subscription, type Usage, type UsageSummary } from "@/lib/api"

const MONTHS = ["январь", "февраль", "март", "апрель", "май", "июнь", "июль", "август", "сентябрь", "октябрь", "ноябрь", "декабрь"]
const monthName = (key: string) => {
  const [year, month] = key.split("-").map(Number)
  return month ? `${MONTHS[month - 1]} ${year}` : key
}
const average = (u: Usage, count: number) => {
  const usd = usageUsd(u)
  return usd != null && count ? usd / count : null
}

function Stat({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div className="grid gap-1 rounded-lg border p-3">
      <span className="text-xs text-muted-foreground">{label}</span>
      <span className="text-xl font-semibold tabular-nums">{value}</span>
      {hint && <span className="text-xs text-muted-foreground">{hint}</span>}
    </div>
  )
}

/** The share of the plan when it is known, the API price otherwise. */
const price = (u: Usage) => fmtUsd(usageUsd(u))
const apiHint = (u: Usage) => (u.subscriptionUsd != null && u.costUsd != null ? `${fmtUsd(u.costUsd)} по ценам API` : undefined)

/** The Claude plan the prices are split by: the signed-in account's, or the author's own figure. */
function PlanPrice({ subscription }: { subscription: Subscription }) {
  const queryClient = useQueryClient()
  const { plan, recentUsd, rate } = subscription
  // The parent keys this by the saved figure, so a save starts it afresh.
  const [value, setValue] = useState(plan && !plan.auto ? String(plan.usd) : "")
  const save = async (usd: string | null) => {
    try {
      await put("/api/settings", { claudePlanUsd: usd === null || usd.trim() === "" ? null : Number(usd.replace(",", ".")) })
      await queryClient.invalidateQueries({ queryKey: ["usage"] })
      await queryClient.invalidateQueries({ queryKey: ["videos"] })
      toast.success(usd?.trim() ? "Цена подписки сохранена" : "Цена подписки — по тарифу аккаунта")
    } catch (error) {
      toast.error((error as Error).message)
    }
  }
  return (
    <div className="grid gap-2 rounded-lg border p-3 text-sm">
      <span className="font-medium">Подписка Claude</span>
      <span className="text-muted-foreground">
        {plan
          ? `${plan.auto ? `Тариф аккаунта: ${plan.name}, $${plan.usd} в месяц.` : `Указано: $${plan.usd} в месяц.`} За 30 дней агент наработал на ${fmtUsd(recentUsd)} по ценам API${rate != null && rate < 1 ? `, так что доллар его работы стоит ${fmtUsd(rate)}` : ""}.`
          : "Тариф аккаунта не определился: командный план или вход по токену. Укажите цену подписки, и стоимость роликов посчитается из неё, а не по ценам API."}
      </span>
      <form className="flex flex-wrap items-center gap-2" onSubmit={(e) => { e.preventDefault(); save(value) }}>
        <Input className="w-28" inputMode="decimal" value={value} onChange={(e) => setValue(e.target.value)} placeholder={plan?.auto ? String(plan.usd) : "200"} />
        <span className="text-muted-foreground">$ в месяц</span>
        <Button type="submit" size="sm" variant="outline">Сохранить</Button>
        {plan && !plan.auto && <Button type="button" size="sm" variant="ghost" onClick={() => save(null)}>По тарифу аккаунта</Button>}
      </form>
      <span className="text-xs text-muted-foreground">Если подписка нужна не только Cutroom, укажите часть, которая приходится на монтаж.</span>
    </div>
  )
}

/** What the editing agent spent: overall, per video, per model and per month. */
export function UsageStats() {
  const { data } = useQuery({ queryKey: ["usage"], queryFn: () => api<UsageSummary>("/api/usage"), refetchInterval: 10000 })
  if (!data) return null
  const { total, videos, byModel, byMonth, subscription } = data
  if (!total.runs) return <p className="text-sm text-muted-foreground">Агент ещё ничего не монтировал.</p>

  return (
    <div className="grid gap-6">
      <div className="grid gap-3 sm:grid-cols-3">
        <Stat
          label={total.subscriptionUsd != null ? "Всего из подписки" : "Всего по ценам API"}
          value={price(total)}
          hint={[apiHint(total), total.unpricedRuns ? `без ${total.unpricedRuns} прогонов, где агент не сообщил цену` : null].filter(Boolean).join(", ") || undefined}
        />
        <Stat label="В среднем за ролик" value={fmtUsd(average(total, videos.length))} hint={`роликов ${videos.length}`} />
        <Stat label="Прогонов агента" value={String(total.runs)} hint={`${fmtTokens(total.tokens)} токенов`} />
      </div>

      <div className="grid gap-2">
        <h3 className="text-sm font-medium">По роликам</h3>
        <div className="overflow-x-auto rounded-lg border">
          <table className="w-full min-w-[520px] text-sm">
            <thead className="bg-muted/50 text-left text-xs text-muted-foreground">
              <tr>
                <th className="px-3 py-2 font-medium">Ролик</th>
                <th className="whitespace-nowrap px-3 py-2 text-right font-medium">Прогонов</th>
                <th className="whitespace-nowrap px-3 py-2 text-right font-medium">Токенов</th>
                <th className="whitespace-nowrap px-3 py-2 text-right font-medium">Стоимость</th>
              </tr>
            </thead>
            <tbody>
              {videos.map((v) => (
                <tr key={v.id} className="border-t">
                  <td className="px-3 py-2">
                    <Link to={`/video/${v.id}`} className="font-medium hover:underline">{v.title}</Link>
                    <div className="text-xs text-muted-foreground">{STAGE_LABEL[v.stage]}{v.lastRunAt ? ` · ${fmtDate(v.lastRunAt)}` : ""}</div>
                  </td>
                  <td className="whitespace-nowrap px-3 py-2 text-right tabular-nums">{v.runs}</td>
                  <td className="whitespace-nowrap px-3 py-2 text-right tabular-nums">{fmtTokens(v.tokens)}</td>
                  <td className="whitespace-nowrap px-3 py-2 text-right tabular-nums" title={apiHint(v)}>{price(v)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      <div className="grid gap-6 sm:grid-cols-2">
        <div className="grid content-start gap-2">
          <h3 className="text-sm font-medium">По моделям</h3>
          {byModel.map((m) => (
            <div key={`${m.agent}:${m.model}`} className="flex items-baseline justify-between gap-3 text-sm">
              <span className="min-w-0 truncate">{m.model ?? m.agent} <span className="text-xs text-muted-foreground">· прогонов {m.runs}</span></span>
              <span className="shrink-0 tabular-nums" title={apiHint(m)}>{price(m)}</span>
            </div>
          ))}
        </div>
        <div className="grid content-start gap-2">
          <h3 className="text-sm font-medium">По месяцам</h3>
          {byMonth.map((m) => (
            <div key={m.month} className="flex items-baseline justify-between gap-3 text-sm">
              <span>{monthName(m.month)} <span className="text-xs text-muted-foreground">· прогонов {m.runs}</span></span>
              <span className="tabular-nums" title={apiHint(m)}>{price(m)}</span>
            </div>
          ))}
        </div>
      </div>

      <PlanPrice key={subscription.plan && !subscription.plan.auto ? subscription.plan.usd : "auto"} subscription={subscription} />

      <p className="text-sm text-muted-foreground">
        Claude Code считает каждый прогон по ценам API, а по подписке это в разы больше настоящих денег. Поэтому цена подписки за месяц делится на всю работу агента за этот месяц, и ролик стоит свою долю; для текущего месяца берутся последние 30 дней. Доля не бывает больше цены API. Цена по API — в подсказке у суммы. Codex сообщает только токены. Учитываются все попытки агента, в том числе повторные после проверки; прогон, остановленный кнопкой, свой расход не сообщает. Ролики, удалённые из Cutroom, уходят из статистики вместе со своими прогонами.
      </p>
    </div>
  )
}
