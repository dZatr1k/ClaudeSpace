// Subscription limits (agent `limits`, BACKLOG 24): labels, reset times and what the status bar shows.
// The agent may answer with an older snapshot (the token expired while no chat ran): a limit whose reset time has
// passed is shown as 0 %, since a window that has reset starts empty.
import type { LimitItem, Limits } from '@shared/model';
import { t } from '../i18n/ru';

const L = () => t.limits;
const SEV = { normal: 0, warning: 1, critical: 2 } as const;
const WEEKDAYS = ['вс', 'пн', 'вт', 'ср', 'чт', 'пт', 'сб'];
const MONTHS = [
  'янв.',
  'февр.',
  'марта',
  'апр.',
  'мая',
  'июня',
  'июля',
  'авг.',
  'сент.',
  'окт.',
  'нояб.',
  'дек.',
];

export type Severity = LimitItem['severity'];

export interface ShownLimit {
  item: LimitItem;
  label: string;
  /** percent now: 0 once the reset time has passed */
  percent: number;
  severity: Severity;
  /** the reset time has passed since the snapshot */
  reset: boolean;
}

export function limitLabel(item: LimitItem): string {
  return L().kinds[item.kind] ?? item.kind.replace(/_/g, ' ');
}

export function shown(item: LimitItem, now = Date.now()): ShownLimit {
  const reset = item.resetsAt !== null && item.resetsAt <= now;
  return {
    item,
    label: limitLabel(item),
    percent: reset ? 0 : item.percent,
    severity: reset ? 'normal' : item.severity,
    reset,
  };
}

export function formatPct(n: number): string {
  return `${Math.round(n)}%`;
}

function hhmm(d: Date): string {
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

function dayStart(ms: number): number {
  const d = new Date(ms);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

/** «в 01:00» today, «завтра в 07:00», «вчера в 07:00», else «пн 15 дек. в 07:00». */
export function formatWhen(ms: number, now = Date.now()): string {
  const d = new Date(ms);
  const days = Math.round((dayStart(ms) - dayStart(now)) / 86_400_000);
  if (days === 0) return `в ${hhmm(d)}`;
  if (days === 1) return `завтра в ${hhmm(d)}`;
  if (days === -1) return `вчера в ${hhmm(d)}`;
  return `${WEEKDAYS[d.getDay()]} ${d.getDate()} ${MONTHS[d.getMonth()]} в ${hhmm(d)}`;
}

/** when the data was read, for «на …»: «20:41», «20:41 вчера», «20:41, 12 дек.» */
export function formatStamp(ms: number, now = Date.now()): string {
  const d = new Date(ms);
  const days = Math.round((dayStart(now) - dayStart(ms)) / 86_400_000);
  if (days === 0) return hhmm(d);
  if (days === 1) return `${hhmm(d)} вчера`;
  return `${hhmm(d)}, ${d.getDate()} ${MONTHS[d.getMonth()]}`;
}

/** time left: «45 мин», «4 ч 19 мин», «2 д 5 ч» */
export function formatLeftMs(ms: number): string {
  const m = Math.max(1, Math.ceil(ms / 60_000));
  if (m < 60) return `${m} мин`;
  if (m < 24 * 60) return `${Math.floor(m / 60)} ч ${m % 60} мин`;
  const h = Math.floor(m / 60);
  return `${Math.floor(h / 24)} д ${h % 24} ч`;
}

/** «сброс в 01:00, через 4 ч 19 мин»; after the reset «сброшен в 01:00»; no time → '' */
export function resetText(s: ShownLimit, now = Date.now(), withLeft = true): string {
  const at = s.item.resetsAt;
  if (at === null) return '';
  if (s.reset) return L().resetDone(formatWhen(at, now));
  const when = L().resetAt(formatWhen(at, now));
  return withLeft ? `${when}, ${L().resetIn(formatLeftMs(at - now))}` : when;
}

/** «Pro», «Max 20x», «Team»; null when unknown */
export function planLabel(plan: string | null, tier: string | null): string | null {
  const x = tier ? /max_(\d+x)\b/i.exec(tier) : null;
  if (x) return `Max ${x[1]}`;
  if (!plan) return null;
  return plan.charAt(0).toUpperCase() + plan.slice(1);
}

export function worst(list: ShownLimit[]): Severity {
  return list.reduce<Severity>((w, s) => (SEV[s.severity] > SEV[w] ? s.severity : w), 'normal');
}

/** The 5-hour window: the session limit's reset time (exact, unlike ccusage's block end, BACKLOG 17). */
export function sessionReset(limits: Limits | null, now = Date.now()): number | null {
  const s = limits?.items.find((i) => i.kind === 'session');
  return s?.resetsAt && s.resetsAt > now ? s.resetsAt : null;
}

export interface StatusBarLimit {
  label: string;
  percent: number;
  severity: Severity;
  /** «сброс завтра в 01:00», «сброшен в 01:00»; '' when the reset time is unknown */
  reset: string;
}

export interface StatusLimits {
  /** «5 ч: 7% · неделя: 1%»: the menu hints and the accessible name of the status bar meters */
  text: string;
  /** what the status bar meters show, in this order */
  bars: StatusBarLimit[];
  severity: Severity;
  tip: string;
}

/** Status bar: the 5-hour window and the fullest weekly limit, worst severity, a tooltip with all limits. */
export function statusLimits(limits: Limits | null, now = Date.now()): StatusLimits | null {
  if (!limits || !limits.items.length) return null;
  const all = limits.items.map((i) => shown(i, now));
  const session = all.find((s) => s.item.kind === 'session') ?? all.find((s) => s.item.group === 'session');
  const weekly = all
    .filter((s) => s !== session && (s.item.group === 'weekly' || s.item.kind.startsWith('weekly')))
    .sort((a, b) => b.percent - a.percent)[0];
  const bar = (label: string, s: ShownLimit): StatusBarLimit => ({
    label,
    percent: s.percent,
    severity: s.severity,
    reset: resetText(s, now, false),
  });
  let bars = [session && bar(L().shortSession, session), weekly && bar(L().shortWeek, weekly)].filter(
    Boolean,
  ) as StatusBarLimit[];
  if (!bars.length) bars = [bar(all[0]!.label, all[0]!)];
  const text = bars.map((b) => `${b.label}: ${formatPct(b.percent)}`).join(' · ');
  const at = limits.at ? L().at(formatStamp(limits.at, now)) : '';
  const lines = all.map((s) => L().tipLine(s.label, formatPct(s.percent), resetText(s, now, false)));
  const tip = L().tip(planLabel(limits.plan, limits.tier) ?? '', lines, at);
  return {
    text,
    bars,
    severity: worst(all),
    tip: limits.ok ? tip : `${tip}\n${L().errors[limits.error ?? 'helper']}`,
  };
}
