// «Расход»: the subscription limits (what /usage in Claude Code shows), the current 5-hour window (tokens, time to
// reset, pace, projection) and the period's usage by day, project and model. One measure (tokens), one hue; values in
// text tokens, the bar only carries magnitude. A limit's bar turns yellow or red only with a warning sign next to it.
// Data: agent limits (limits.py, cached 1 min, BACKLOG 24), usage_report (days before yesterday are kept on the VM) and
// usage_window (ccusage blocks), both cached 2 min. The last answers stay in the store: the screen opens with them.
import { CircleAlert, RefreshCw, TriangleAlert } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { UsageDay } from '@shared/protocol';
import { agent } from '../../bridge';
import { t } from '../../i18n/ru';
import { axisTokens, formatModel, formatTokens } from '../../lib/format';
import {
  formatPct,
  formatStamp,
  planLabel,
  resetText,
  sessionReset,
  shown,
  type ShownLimit,
} from '../../lib/limits';
import { useConn } from '../../stores/conn';
import { currentAccount, useData, type UsageOk } from '../../stores/data';
import { accountName, several } from '../../lib/accounts';
import { Button } from '../ui/Button';

const U = () => t.usage;
const L = () => t.limits;
const WINDOW_MS = 5 * 3_600_000;
type Period = 7 | 14 | 30;
const usd = (n: number) => `$${n >= 100 ? Math.round(n) : n.toFixed(2)}`;

function hhmm(ms: number) {
  const d = new Date(ms);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

function dayLabel(day: string, long = false): string {
  const [y, m, d] = day.split('-').map(Number);
  const dt = new Date(y ?? 2000, (m ?? 1) - 1, d ?? 1);
  return long
    ? dt.toLocaleDateString('ru-RU', { weekday: 'short', day: 'numeric', month: 'long' })
    : String(dt.getDate());
}

function Tile({
  label,
  value,
  sub,
  children,
}: {
  label: string;
  value: React.ReactNode;
  sub?: string;
  children?: React.ReactNode;
}) {
  return (
    <div className="min-w-0 rounded-[8px] border border-line bg-base px-3 py-2.5">
      <div className="text-[12px] text-muted">{label}</div>
      <div className="tnum mt-0.5 flex items-center gap-1.5 text-[20px] font-semibold leading-tight">
        {value}
      </div>
      {sub && <div className="tnum mt-0.5 truncate text-[12px] text-faint">{sub}</div>}
      {children}
    </div>
  );
}

/** why the numbers below are not fresh */
function Problem({ text }: { text: string }) {
  return (
    <p className="mb-2 flex items-start gap-1.5 text-[12px] leading-snug text-st-waiting" role="status">
      <TriangleAlert size={13} className="mt-px shrink-0" aria-hidden />
      <span>{text}</span>
    </p>
  );
}

function Window({ err }: { err: string | null }) {
  const w = useData((d) => d.usageWindow);
  const a = w?.active;
  // ccusage starts its blocks on the hour and ends them 5 hours later, which is not when the limit resets
  // (BACKLOG 17): the session limit's reset time is exact, so it wins when the agent could read it
  const real = sessionReset(useData((d) => d.limits));
  // a window that ended since the last answer says nothing about the current one. The box is as tall as the tiles
  // that replace it.
  if (!a || a.end <= Date.now())
    return (
      <p
        className="min-h-24 rounded-[8px] border border-line bg-base px-3 py-3 text-[13px] text-muted"
        role="status"
      >
        {err ? t.info.failed(err) : w && !a ? U().noWindow : U().windowLoading}
      </p>
    );
  const end = real ?? a.end;
  const start = real ? real - WINDOW_MS : a.start;
  const leftMin = real ? Math.max(0, Math.ceil((real - Date.now()) / 60_000)) : a.leftMin;
  const elapsed = Math.min(1, Math.max(0, (Date.now() - start) / (end - start)));
  const left = `${Math.floor(leftMin / 60)} ч ${String(leftMin % 60).padStart(2, '0')} мин`;
  return (
    <>
      {err && <Problem text={t.info.failed(err)} />}
      <div className="grid grid-cols-2 gap-2 lg:grid-cols-4" data-testid="usage-window">
        <Tile label={U().inWindow} value={formatTokens(a.tokens)} sub={U().apiPrice(usd(a.costUsd))} />
        <Tile
          label={U().resetIn}
          value={left}
          sub={real ? U().resetAt(hhmm(end)) : U().resetApprox(hhmm(end))}
        >
          <div
            className="mt-1.5 h-1 overflow-hidden rounded-full bg-hover"
            role="progressbar"
            aria-label={U().windowElapsed}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={Math.round(elapsed * 100)}
          >
            <div className="h-full rounded-full bg-accent" style={{ width: `${elapsed * 100}%` }} />
          </div>
        </Tile>
        <Tile
          label={U().pace}
          value={a.tpm ? U().perMin(formatTokens(a.tpm)) : '—'}
          sub={a.costPerHour ? U().perHour(usd(a.costPerHour)) : undefined}
        />
        <Tile
          label={U().projected}
          value={a.projectedTokens ? formatTokens(a.projectedTokens) : '—'}
          sub={a.projectedCostUsd ? U().apiPrice(usd(a.projectedCostUsd)) : undefined}
        />
      </div>
    </>
  );
}

const BAR: Record<ShownLimit['severity'], string> = {
  normal: 'bg-accent',
  warning: 'bg-st-waiting',
  critical: 'bg-st-error',
};

function LimitTile({ s, now }: { s: ShownLimit; now: number }) {
  const Icon = s.severity === 'critical' ? CircleAlert : s.severity === 'warning' ? TriangleAlert : null;
  return (
    <Tile
      label={s.label}
      value={
        <>
          {formatPct(s.percent)}
          {Icon && (
            <Icon
              size={16}
              className={s.severity === 'critical' ? 'text-st-error' : 'text-st-waiting'}
              aria-label={s.severity === 'critical' ? L().critical : L().warning}
            />
          )}
        </>
      }
      sub={resetText(s, now)}
    >
      <div
        className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-hover"
        role="progressbar"
        aria-label={L().used(s.label)}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(Math.min(100, s.percent))}
      >
        <div
          className={`h-full rounded-full ${BAR[s.severity]}`}
          style={{ width: `${Math.min(100, s.percent)}%` }}
        />
      </div>
    </Tile>
  );
}

function LimitsSection() {
  const online = useConn((c) => c.state.kind === 'online');
  const limits = useData((d) => d.limits);
  // the current Claude Code account's limits (BACKLOG 23); its name in the title when there are several
  const accounts = useData((d) => d.accounts);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const load = useCallback(async (maxAge: number) => {
    setBusy(true);
    try {
      const account = currentAccount(useData.getState());
      useData.getState().setLimits(await agent('limits', { maxAge, account }), account);
      setErr(null);
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  }, []);
  useEffect(() => {
    if (online) void load(60);
  }, [online, load]);
  const now = Date.now();
  const plan = limits ? planLabel(limits.plan, limits.tier) : null;
  const list = (limits?.items ?? []).map((i) => shown(i, now));
  const problem =
    limits && !limits.ok
      ? [
          L().errors[limits.error ?? 'helper'] ?? L().errors.helper,
          limits.detail && (limits.error === 'http' || limits.error === 'network')
            ? `(${limits.detail})`
            : '',
          list.length && limits.at ? L().shownFrom(formatStamp(limits.at, now)) : '',
        ]
          .filter(Boolean)
          .join(' ')
      : null;
  return (
    <section data-testid="usage-limits">
      <div className="mb-2 flex items-center gap-2">
        <h3 className="text-[13px] font-semibold">
          {L().title}
          {several(accounts) && (
            <span className="font-normal text-muted"> · {accountName(accounts, accounts?.current)}</span>
          )}
        </h3>
        {plan && <span className="text-[12px] text-muted">{plan}</span>}
        <span className="flex-1" />
        {limits?.at && <span className="text-[12px] text-faint">{L().at(formatStamp(limits.at, now))}</span>}
        <Button
          data-ui="usage.limits.refresh"
          small
          onClick={() => void load(0)}
          disabled={busy || !online}
          title={L().refresh}
        >
          <RefreshCw size={12} className={busy ? 'anim-spin' : ''} aria-hidden />
          {t.system.refresh}
        </Button>
      </div>
      {problem && <Problem text={problem} />}
      {list.length > 0 ? (
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          {list.map((s) => (
            <LimitTile key={`${s.item.kind}:${s.item.scope ?? ''}`} s={s} now={now} />
          ))}
        </div>
      ) : (
        !limits && (
          <p className="text-[13px] text-muted" role="status">
            {err ? t.info.failed(err) : online ? L().loading : t.system.offline}
          </p>
        )
      )}
      {list.length > 0 && <p className="mt-2 text-[12px] leading-snug text-faint">{L().note}</p>}
    </section>
  );
}

/** nice round axis maximum and 3 ticks */
function ticks(max: number): number[] {
  if (max <= 0) return [0];
  const p = 10 ** Math.floor(Math.log10(max));
  const step = [1, 2, 2.5, 5, 10].map((k) => (k * p) / 2).find((s) => s * 3 >= max) ?? p * 5;
  return [0, step, step * 2, step * 3].filter((v, i) => i === 0 || v - step < max);
}

function DailyChart({ daily }: { daily: UsageDay[] }) {
  const [hover, setHover] = useState<number | null>(null);
  const W = 640;
  const H = 180;
  const padL = 48;
  const padB = 22;
  const padT = 8;
  const max = Math.max(...daily.map((d) => d.tokens), 1);
  const tk = ticks(max);
  const top = tk[tk.length - 1] ?? max;
  const plotW = W - padL;
  const plotH = H - padB - padT;
  const col = plotW / daily.length;
  const bw = Math.max(3, Math.min(28, col - 2 * Math.max(1, col * 0.18)));
  const y = (v: number) => padT + plotH - (plotH * v) / top;
  const every = daily.length > 14 ? 3 : daily.length > 7 ? 2 : 1;
  const h = hover !== null ? daily[hover] : null;
  return (
    <div className="relative">
      <svg
        viewBox={`0 0 ${W} ${H}`}
        className="block h-auto w-full"
        role="img"
        aria-label={U().dailyAria(formatTokens(daily.reduce((n, d) => n + d.tokens, 0)), daily.length)}
        onMouseLeave={() => setHover(null)}
      >
        {tk.map((v) => (
          <g key={v}>
            <line x1={padL} x2={W} y1={y(v)} y2={y(v)} stroke="var(--border)" strokeWidth={1} />
            <text
              x={padL - 6}
              y={y(v) + 4}
              textAnchor="end"
              fontSize={11}
              fill="var(--text-faint)"
              className="tnum"
            >
              {axisTokens(v)}
            </text>
          </g>
        ))}
        {daily.map((d, i) => {
          const x = padL + i * col + (col - bw) / 2;
          const bh = d.tokens > 0 ? Math.max(2, plotH - (y(d.tokens) - padT)) : 0;
          const r = Math.min(4, bw / 2, bh);
          const yt = padT + plotH - bh;
          return (
            <g key={d.day} onMouseEnter={() => setHover(i)}>
              {bh > 0 && (
                <path
                  d={`M${x},${padT + plotH} V${yt + r} Q${x},${yt} ${x + r},${yt} H${x + bw - r} Q${x + bw},${yt} ${x + bw},${yt + r} V${padT + plotH} Z`}
                  fill="var(--accent)"
                  opacity={hover === null || hover === i ? 1 : 0.45}
                />
              )}
              {(i % every === (daily.length - 1) % every || i === daily.length - 1) && (
                <text
                  x={padL + i * col + col / 2}
                  y={H - 6}
                  textAnchor="middle"
                  fontSize={11}
                  fill={hover === i ? 'var(--text)' : 'var(--text-faint)'}
                  className="tnum"
                >
                  {dayLabel(d.day)}
                </text>
              )}
              {/* hit target on top: the whole column reacts, not only the bar */}
              <rect x={padL + i * col} y={padT} width={col} height={plotH} fill="transparent" />
            </g>
          );
        })}
        <line
          x1={padL}
          x2={W}
          y1={padT + plotH}
          y2={padT + plotH}
          stroke="var(--border-strong)"
          strokeWidth={1}
        />
      </svg>
      {h && hover !== null && (
        <div
          className="pointer-events-none absolute top-1 z-10 min-w-[180px] rounded-[8px] border border-line-strong bg-elevated px-3 py-2 text-[12px] shadow-pop"
          style={{
            left: `${((padL + hover * col + col / 2) / W) * 100}%`,
            transform: hover > daily.length / 2 ? 'translateX(calc(-100% - 10px))' : 'translateX(10px)',
          }}
          role="status"
        >
          <div className="font-semibold">{dayLabel(h.day, true)}</div>
          <div className="tnum mt-1 flex justify-between gap-4">
            <span className="text-muted">{U().tokens}</span>
            {formatTokens(h.tokens)}
          </div>
          <div className="tnum flex justify-between gap-4">
            <span className="text-muted">{U().byApi}</span>
            {usd(h.costUsd)}
          </div>
          {Object.entries(h.models)
            .sort((a, b) => b[1] - a[1])
            .slice(0, 3)
            .map(([m, v]) => (
              <div key={m} className="tnum flex justify-between gap-4 text-faint">
                <span>{formatModel(m)}</span>
                {formatTokens(v)}
              </div>
            ))}
        </div>
      )}
      <table className="sr-only">
        <caption>{U().byDay}</caption>
        <tbody>
          {daily.map((d) => (
            <tr key={d.day}>
              <th scope="row">{dayLabel(d.day, true)}</th>
              <td>{formatTokens(d.tokens)}</td>
              <td>{usd(d.costUsd)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Bars({
  rows,
}: {
  rows: { key: string; label: string; tokens: number; costUsd: number; sub?: string }[];
}) {
  const max = Math.max(1, ...rows.map((r) => r.tokens));
  return (
    <ul className="space-y-1.5">
      {rows.map((r) => (
        <li key={r.key} className="grid grid-cols-[minmax(0,9rem)_1fr_auto] items-center gap-3 text-[12px]">
          <span className="truncate" title={r.sub ? `${r.label} · ${r.sub}` : r.label}>
            {r.label}
          </span>
          <span className="h-2.5 rounded-[3px] bg-hover">
            <span
              className="block h-full rounded-[3px] bg-accent"
              style={{ width: `${Math.max(1, (100 * r.tokens) / max)}%` }}
            />
          </span>
          <span className="tnum w-28 text-right">
            {formatTokens(r.tokens)} <span className="text-faint">· {usd(r.costUsd)}</span>
          </span>
        </li>
      ))}
    </ul>
  );
}

export function UsageReportPane() {
  return (
    <div className="space-y-5">
      <LimitsSection />
      <CcusageReport />
    </div>
  );
}

const NO_CCUSAGE = 'ccusage не установлен';
const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));

// One request at a time, whatever period is chosen meanwhile: the agent has two workers for slow calls, and the
// first answer of a window can take a minute.
let windowRun: Promise<string | null> | null = null;
/** -> what went wrong, or null */
function loadWindow(maxAge: number): Promise<string | null> {
  windowRun ??= agent('usage_window', { maxAge })
    .then((w) => {
      if (!w.ok) return w.error;
      useData.getState().setUsageWindow(w);
      return null;
    }, errorText)
    .finally(() => {
      windowRun = null;
    });
  return windowRun;
}

function CcusageReport() {
  const online = useConn((c) => c.state.kind === 'online');
  const reports = useData((d) => d.usageReports);
  const [period, setPeriod] = useState<Period>(7);
  /** the period on the chart while the chosen one has no answer yet */
  const [before, setBefore] = useState<Period>(7);
  const [err, setErr] = useState<string | null>(null);
  const [windowErr, setWindowErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // only the latest request says whether the screen is busy and what failed
  const seq = useRef(0);
  const load = useCallback(async (days: Period, maxAge: number) => {
    const my = ++seq.current;
    setBusy(true);
    const failed = await agent('usage_report', { days, maxAge }).then((res) => {
      if (!res.ok) return res.error;
      useData.getState().setUsageReport(res);
      return null;
    }, errorText);
    if (my !== seq.current) return;
    setErr(failed);
    if (failed !== NO_CCUSAGE) {
      const w = await loadWindow(maxAge);
      if (my !== seq.current) return;
      setWindowErr(w);
    }
    setBusy(false);
  }, []);
  useEffect(() => {
    if (online) void load(period, 120);
  }, [online, period, load]);
  const r = reports[period] ?? reports[before];

  const head = (
    <div className="mb-3 flex items-center gap-2">
      <div
        className="flex rounded-[6px] border border-line-strong p-0.5 text-[12px]"
        role="group"
        aria-label={U().period}
      >
        {([7, 14, 30] as const).map((p) => (
          <button
            data-ui="usage.period"
            key={p}
            type="button"
            aria-pressed={period === p}
            className={`rounded-[4px] px-2.5 py-0.5 ${period === p ? 'bg-selected font-medium text-fg' : 'text-muted hover:text-fg'}`}
            onClick={() => {
              if (reports[period]) setBefore(period);
              setPeriod(p);
            }}
          >
            {U().days(p)}
          </button>
        ))}
      </div>
      <span className="flex-1" />
      {r && <span className="text-[12px] text-faint">{t.system.updated(hhmm(r.at))}</span>}
      <Button data-ui="usage.refresh" small onClick={() => void load(period, 0)} disabled={busy || !online}>
        <RefreshCw size={12} className={busy ? 'anim-spin' : ''} aria-hidden />
        {t.system.refresh}
      </Button>
    </div>
  );

  if (err === NO_CCUSAGE)
    return (
      <div className="space-y-2 text-[13px]">
        <div>{t.system.noCcusage}</div>
        <code className="selectable inline-block rounded-[4px] border border-line bg-base px-2 py-1 font-mono text-[12px]">
          {t.system.ccusageInstall}
        </code>
      </div>
    );
  return (
    <div className="space-y-5 text-[13px]" data-testid="usage-report">
      <section>
        <h3 className="mb-2 text-[13px] font-semibold">{t.system.usageWindow}</h3>
        <Window err={windowErr} />
      </section>
      {!r && (
        <p className="text-muted" role="status">
          {err ? t.info.failed(err) : online ? U().loading : t.system.offline}
        </p>
      )}
      {r && <Charts r={r} head={head} err={err} />}
      <p className="text-[12px] leading-snug text-faint">{U().note}</p>
    </div>
  );
}

function Charts({ r, head, err }: { r: UsageOk; head: React.ReactNode; err: string | null }) {
  const other = U().otherProjects;
  return (
    <>
      <section>
        {head}
        {err && <Problem text={t.info.failed(err)} />}
        <div className="mb-1 flex items-baseline gap-2">
          <h3 className="text-[13px] font-semibold">{U().byDay}</h3>
          <span className="tnum text-[12px] text-muted">
            {U().total(formatTokens(r.totalTokens), usd(r.totalCostUsd))}
          </span>
        </div>
        <DailyChart daily={r.daily} />
      </section>
      <div className="grid gap-5 lg:grid-cols-2">
        <section>
          <h3 className="mb-2 text-[13px] font-semibold">{U().byProject}</h3>
          {r.projects.length ? (
            <Bars
              rows={r.projects.map((p) => ({
                key: p.folder ?? '',
                label: p.label ?? other,
                tokens: p.tokens,
                costUsd: p.costUsd,
                sub: U().chats(p.chats),
              }))}
            />
          ) : (
            <p className="text-[12px] text-muted">{U().empty}</p>
          )}
        </section>
        <section>
          <h3 className="mb-2 text-[13px] font-semibold">{U().byModel}</h3>
          {r.models.length ? (
            <Bars
              rows={r.models.map((m) => ({
                key: m.name,
                label: formatModel(m.name),
                tokens: m.tokens,
                costUsd: m.costUsd,
              }))}
            />
          ) : (
            <p className="text-[12px] text-muted">{U().empty}</p>
          )}
        </section>
      </div>
    </>
  );
}
