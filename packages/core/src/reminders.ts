// Напоминания о брожении партии: что и когда напомнить — по плану брожения, записям журнала и времени. Чистые функции;
// проход раз в 5 минут и журнал уже отработанных ключей (brew_reminders) — у сервиса (apps/api/src/brews/reminders).
// Правила и тексты — как у Python (service/app/brewery/reminders.py, schedule и Reminders.due); где партия сейчас,
// «пора» и «похоже, закончилось» — fermentPlan, fermentAdvice, fermentCalm (ferment.ts).
//
// Этап «выдержка» кончается через свои дни (stage-N, у последнего — end). «До плотности» и «до FG» — по замерам:
// цель достигнута, брожение замедлилось или плотность встала (тот же ключ), а встала выше плана — «застряло»
// (stuck-N), и тогда «пора» по дням этого этапа не зовёт дальше. Прикидка дней этапа по плотности прошла без
// свежих замеров — «пора замерить» (measure-N, одно в сутки брожения). Сухое охмеление — при своей плотности (dry-gN)
// или в свой день (dry-N). На выдержке плотность стоит двое суток — «похоже, закончилось» (stable-N) или «застряло».
// Этап, начатый по факту, и уже записанное сухое — отмечаются молча (silent). Ключи появляются по мере замеров,
// поэтому сроков нигде не хранят: что пора, пересчитывается на каждом проходе.
import { z } from 'zod'
import { platoFromSg } from './beer'
import type { Reminder } from './daysteps'
import { dueReminders } from './daysteps'
import { DAY, fermentAdvice, fermentCalm, fermentFinal, fermentPlan, fermentStuck, gravityStable, targetOf } from './ferment'
import type { Fact, FermentAdvice, PlanIn } from './ferment'
import { ruFixed, ruNum } from './format'

/** Напоминание опоздало больше чем на столько (варку записали задним числом, сервис стоял) — отмечается молча, с. */
export const FERMENT_LATE = 12 * 3600
/** Партии, начатые раньше стольких дней назад, не смотрим. */
export const FERMENT_SCAN_DAYS = 120
/** Записи журнала, от которых зависит расписание. */
export const FERMENT_FACTS = ['pitch', 'stage', 'cold_crash', 'og', 'gravity', 'fg', 'dry_hop'] as const
/** Замер свежее — «пора замерить» не нужно, с. */
const FRESH = 20 * 3600

/** Запись журнала для напоминаний: у сухого охмеления — состав (text), createdAt — когда её внесли (unix, с). */
export interface ReminderFact extends Fact { text?: string | null; createdAt?: number | null }

/** План партии из базы — то, что читают напоминания (PlanIn); лишнее отбрасывается, чужое — не план. */
export const fermentPlanSchema = z.object({
  og: z.number().nullish(),
  fg: z.number().nullish(),
  fermentation: z.array(z.object({
    name: z.string().nullish(),
    temp: z.number(),
    days: z.number(),
    until: z.enum(['gravity', 'fg', 'days']).nullish(),
    gravity: z.number().nullish(),
  })).nullish(),
  dryHops: z.array(z.object({ day: z.number().nullish(), gravity: z.number().nullish(), items: z.array(z.string()) })).nullish(),
})

/** «1,024 (6,0 °P)» — знаков всегда столько же, сколько на сайте: 6,0, а не 6. */
export const gravityText = (sg: number) => `${ruFixed(sg, 3)} (${ruFixed(platoFromSg(sg), 1)} °P)`

type StageIn = NonNullable<PlanIn['fermentation']>[number]

/** Условие этапа для текста: «до 1,024 (6,0 °P)» (цель партии, если дана), «до конечной плотности», «3 дн.». */
export function conditionText(st: StageIn, target: number | null = null) {
  const until = st.until ?? 'days'
  if (until === 'gravity') {
    const sg = target ?? st.gravity
    return sg != null ? `до ${gravityText(sg)}` : 'до плотности'
  }
  if (until === 'fg') return 'до конечной плотности'
  return `${ruNum(st.days)} дн.`
}

/** С какого момента замер известен: внесённый задним числом напоминает с записи, а не с замера; расписание на
 *  прошлый момент (now раньше записи) — по времени замера. */
const seen = (e: ReminderFact, now: number) => {
  const created = e.createdAt ?? e.at
  return created <= now ? Math.max(e.at, created) : e.at
}

/** Записаны ли закладки сухого: запись «сухое охмеление» несёт состав закладки, старые без него — по порядку
 *  оставшимся (как в интерфейсе). */
function hopped(dryHops: { items: string[] }[], entries: ReminderFact[]) {
  const left = entries.filter(e => e.kind === 'dry_hop').toSorted((a, b) => a.at - b.at)
  const done = dryHops.map((dh) => {
    const k = left.findIndex(e => e.text === dh.items.join(', '))
    return k >= 0 ? left.splice(k, 1)[0]! : null
  })
  return done.map(d => d ?? left.shift() ?? null)
}

/** Начало брожения для напоминаний: первая задача дрожжей, иначе конец варочного дня. */
export function fermentReminderStart(entries: Fact[], dayEndedAt: number) {
  const pitches = entries.filter(e => e.kind === 'pitch').map(e => e.at)
  return pitches.length ? Math.min(...pitches) : dayEndedAt
}

/** Напоминания о брожении на момент now — по времени (и будущие, и прошедшие): ключ, когда, заголовок, текст, молча
 *  ли. start — начало брожения; entries — записи журнала (FERMENT_FACTS), now нужно этапам по плотности: где партия
 *  сейчас и пора ли замерить. Как у сервиса (reminders.py, schedule). */
export function fermentReminders(plan: PlanIn | null | undefined, start: number, entries: ReminderFact[], now: number): Reminder[] {
  const p = fermentPlan(plan, start, now, null, entries)
  const stages = plan?.fermentation ?? []
  const gravity = entries.filter(e => (e.kind === 'gravity' || e.kind === 'fg') && e.value != null).toSorted((a, b) => a.at - b.at)
  const top = p.og ?? plan?.og ?? null
  const final = fermentFinal(p, plan)
  const out: Reminder[] = []

  const stuck = (sg: number) => ({
    title: 'Похоже, брожение застряло',
    text: `Плотность ${gravityText(sg)} не меняется двое суток, а по плану — ${gravityText(final!)}. `
      + 'Поднимите температуру на 2–3 °C и взболтайте дрожжи',
  })
  /** Заголовок и текст перехода от этапа i к следующему (или конца плана); why — почему пора. */
  const transition = (i: number, why?: string) => {
    const lead = why ? `${why}. ` : ''
    const next = stages[i + 1]
    if (!next) return { title: 'Брожение по плану закончено', text: `${lead}Можно переливать и разливать` }
    const name = next.name || `этап ${i + 2}`
    return { title: `Пора: ${name}`, text: `${lead}${ruNum(next.temp)} °C, ${conditionText(next, p.stages[i + 1]!.target)}` }
  }
  /** На этапе i плотность встала выше плана — по его замерам (с начала до конца): его «пора» по дням — не к
   *  следующему этапу, а сначала помочь дрожжам. */
  const stuckOn = (i: number) => {
    const { from, to } = p.stages[i]!
    const calm = gravityStable(gravity.filter(e => from <= e.at && e.at <= to), top)
    return !!calm && fermentStuck(p, plan, calm.value, i)
  }
  /** Замер, на котором сработало «пора»: цель — первый дошедший, остальное — последний. */
  const factOf = (hit: FermentAdvice) => {
    const same = (e: ReminderFact) => e.at === hit.at && e.value === hit.value
    return (hit.why === 'target' ? gravity.find(same) : gravity.findLast(same))!
  }

  const reasons: string[] = []                    // зачем замерить: этап по прикидке у конца, сухое по плотности
  const measure = (due: number, text: string) => {
    if (now >= due) reasons.push(text)
  }

  const hit = fermentAdvice(p, plan, entries)
  const calm = fermentCalm(p, plan, entries)
  stages.forEach((st, i) => {
    const key = i + 1 < stages.length ? `stage-${i + 1}` : 'end'
    const silent = p.stages.slice(i + 1).some(s => s.manual)     // следующий (или дальше) уже начат по факту
    const dated = p.stages[i]!
    if ((st.until ?? 'days') === 'days') {
      if (!stuckOn(i)) out.push({ key, at: dated.to, ...transition(i), silent })   // застряло — дальше по дням не зовём
    } else if (i === p.current && hit?.why === 'stuck') {
      out.push({ key: `stuck-${i + 1}`, at: seen(factOf(hit), now), ...stuck(hit.value), silent })
    } else if (i === p.current && hit) {
      const sg = gravityText(hit.value)
      const text = hit.why === 'target'
        ? `Плотность ${sg} — цель достигнута`
        : hit.why === 'slow' ? `Брожение замедлилось: плотность ${sg}, цель не наступила` : `Плотность ${sg} не меняется двое суток`
      out.push({ key, at: seen(factOf(hit), now), ...transition(i, text), silent })
    } else if (i === p.current && st.days) {
      measure(dated.from + st.days * DAY,
        `«${st.name || `Этап ${i + 1}`}» по прикидке подходит к концу — ${conditionText(st, dated.target)}`)
    }
  })

  const dryHops = plan?.dryHops ?? []
  const done = hopped(dryHops, entries)
  dryHops.forEach((dh, n) => {
    const items = dh.items.join(', ')
    if (dh.gravity) {
      const target = targetOf(dh.gravity, plan?.og, p.og)!
      const reached = gravity.find(e => e.at >= start && e.value! <= target + 1e-9)
      if (reached) {
        out.push({ key: `dry-g${n}`, at: seen(reached, now), title: 'Сухое охмеление',
          text: `${items} — плотность ${gravityText(reached.value!)}`, silent: done[n] != null })
      } else if (dh.day && done[n] == null) {
        measure(start + (dh.day - 1) * DAY, `Сухое охмеление (${items}) — при ${gravityText(target)}`)
      }
    } else if (dh.day) {                                        // уже заложено — отметить молча
      out.push({ key: `dry-${dh.day}`, at: start + (dh.day - 1) * DAY, title: 'Сухое охмеление', text: items, silent: done[n] != null })
    }
  })

  // «пора замерить» — одно в сутки брожения, пока нет свежего замера
  if (reasons.length && !gravity.some(e => now - e.at < FRESH)) {
    out.push({ key: `measure-${Math.trunc((now - start) / DAY)}`, at: now, title: 'Пора замерить плотность', text: reasons.join('; '), silent: false })
  }

  const last = gravity[gravity.length - 1]
  if (calm && last) {
    if (calm.stuck) {
      out.push({ key: `stuck-${p.current + 1}`, at: seen(last, now), ...stuck(calm.value), silent: false })
    } else {
      // на каждом этапе выдержки — своё: «можно переходить к …», а на последнем — «можно разливать»
      const next = stages[p.current + 1]
      const upcoming = next ? next.name || `этап ${p.current + 2}` : null
      out.push({
        key: `stable-${p.current + 1}`, at: seen(last, now), title: 'Похоже, брожение закончилось',
        text: `Плотность ${gravityText(calm.value)} не меняется двое суток — `
          + (upcoming ? `можно переходить к этапу «${upcoming}»` : 'можно разливать'),
        silent: false,
      })
    }
  }
  return out.toSorted((a, b) => a.at - b.at)
}

/** Партия, за брожением которой следим: варочный день позади, начата не раньше FERMENT_SCAN_DAYS назад и не позже now,
 *  не разлита и не вылита (closed). Как у сервиса (Reminders.due). */
export function watchesFerment(b: { startedAt: number; dayEndedAt: number | null }, closed: boolean, now: number) {
  return !closed && b.dayEndedAt != null && b.startedAt >= now - FERMENT_SCAN_DAYS * DAY && b.startedAt <= now
}

/** Что сделать с напоминаниями о брожении партии в now: remember — пришедшие и ещё не отработанные ключи (done — уже
 *  отработанные), notify — те из них, о которых сказать (не молча и не позже FERMENT_LATE). dayEndedAt — конец
 *  варочного дня (начало брожения, если дрожжи не записаны). */
export function fermentDue(plan: PlanIn | null | undefined, dayEndedAt: number, entries: ReminderFact[], done: ReadonlySet<string>, now: number) {
  const items = fermentReminders(plan, fermentReminderStart(entries, dayEndedAt), entries, now)
  return dueReminders(items, done, now, FERMENT_LATE)
}
