import { Cpu, Gauge, MessageCircleQuestion, Stethoscope, TriangleAlert, UserRound } from 'lucide-react';
import * as A from '../../actions';
import { accountName, limitsLine, several } from '../../lib/accounts';
import { AccountBadge } from '../ui/AccountBadge';
import { DropdownMenu } from '../ui/Menu';
import { useState } from 'react';
import { t } from '../../i18n/ru';
import { formatAgo, formatLeft, formatTokens } from '../../lib/format';
import { formatPct, statusLimits } from '../../lib/limits';
import type { StatusBarLimit } from '../../lib/limits';
import { useConn } from '../../stores/conn';
import { useData } from '../../stores/data';
import { useUi } from '../../stores/ui';
import { ConnDot, ConnPopover } from '../TitleBar/TitleBar';
import { PcLinkIndicator } from './PcLinkIndicator';

export function StatusBar() {
  const conn = useConn((c) => c.state);
  const system = useData((d) => d.system);
  const doctor = useData((d) => d.doctor);
  const usage = useData((d) => d.usage);
  const limits = useData((d) => d.limits);
  const accounts = useData((d) => d.accounts);
  const limitsBy = useData((d) => d.limitsBy);
  const manyAccounts = several(accounts);
  const cur = accounts?.accounts.find((a) => a.id === accounts.current);
  const sessions = useData((d) => d.sessions);
  const hello = useData((d) => d.hello);
  const staleAt = useData((d) => d.staleAt);
  const online = conn.kind === 'online';
  const [pop, setPop] = useState(false);
  const waiting = sessions.filter((s) => s.claude.some((c) => c.status === 'waiting')).length;
  const staleTip = !online && staleAt ? t.statusBar.staleHint(formatAgo(staleAt)) : undefined;
  const ver = system?.claudeVersion ?? hello?.claudeVersion ?? null;
  const dLevel = doctor?.level;
  const dText =
    dLevel === 'error'
      ? t.statusBar.doctorError
      : dLevel === 'warn'
        ? t.statusBar.doctorWarn
        : dLevel === 'ok'
          ? t.statusBar.doctorOk
          : '';
  const dColor =
    dLevel === 'error' ? 'text-st-error' : dLevel === 'warn' ? 'text-st-waiting' : 'text-st-idle';
  const block = usage?.block;
  // real subscription limits when the agent could read them (BACKLOG 24), else ccusage's estimate of the window
  const lim = statusLimits(limits);
  const limColor =
    lim?.severity === 'critical'
      ? 'font-medium text-st-error'
      : lim?.severity === 'warning'
        ? 'font-medium text-st-waiting'
        : '';
  const item =
    'flex h-full items-center gap-1.5 px-2 transition-colors duration-100 hover:bg-hover hover:text-fg';
  return (
    <footer
      data-ui-area="status"
      className="relative flex h-6 shrink-0 items-center border-t border-line bg-surface text-[12px] text-muted tnum"
    >
      <button
        data-ui="status.conn"
        className={`${item} ${online ? '' : 'text-fg'}`}
        onClick={() => setPop((p) => !p)}
        data-testid="status-conn"
        aria-expanded={pop}
        title={t.conn.title}
      >
        <ConnDot size={11} />
        <span className="mono">{hello?.host ?? 'vm'}</span>
      </button>
      {pop && <ConnPopover where="status" onClose={() => setPop(false)} />}
      <span className="h-3 w-px bg-line" />
      {accounts && manyAccounts && (
        <>
          {/* quick switch of the account new chats start on (BACKLOG 23) */}
          <DropdownMenu
            items={[
              ...accounts.accounts.map((a) => ({
                uiId: 'menu.account.switch',
                label: a.name,
                icon: <AccountBadge a={a} />,
                checked: a.current,
                hint: a.loggedIn ? limitsLine(limitsBy[a.id]).text : t.accounts.notLoggedIn,
                disabled: !online || (!a.loggedIn && !a.current),
                run: () => void A.setCurrentAccount(a.id),
              })),
              'sep' as const,
              {
                uiId: 'menu.account.manage',
                label: t.accounts.manage,
                icon: <UserRound size={14} />,
                run: () => useUi.getState().set({ system: 'accounts' }),
              },
            ]}
            trigger={
              <button
                data-ui="status.account"
                className={`${item} ${online ? '' : 'text-faint'}`}
                title={t.accounts.switchTip(accountName(accounts, accounts.current))}
                data-testid="status-account"
              >
                {cur && <AccountBadge a={cur} />}
                <span className="max-w-[14ch] truncate">{accountName(accounts, accounts.current)}</span>
              </button>
            }
          />
          <span className="h-3 w-px bg-line" />
        </>
      )}
      <button
        data-ui="status.resources"
        className={`${item} ${online ? '' : 'text-faint'}`}
        title={staleTip ?? t.statusBar.resourcesTip}
        onClick={() => useUi.getState().set({ system: 'resources' })}
      >
        <Cpu size={13} aria-hidden />
        {system
          ? t.statusBar.resources(system.cpuPct, system.memPct, system.diskPct)
          : t.statusBar.noResources}
      </button>
      <span className="h-3 w-px bg-line" />
      <button
        data-ui="status.doctor"
        className={`${item} ${online ? '' : 'text-faint'}`}
        title={doctor?.message ?? staleTip ?? t.statusBar.doctorTip}
        onClick={() => useUi.getState().set({ system: 'doctor' })}
      >
        <Stethoscope size={13} aria-hidden />
        Claude {ver ?? '?'} <span className={dColor}>{dText}</span>
      </button>
      <span className="h-3 w-px bg-line" />
      <button
        data-ui="status.usage"
        className={`${item} ${online ? '' : 'text-faint'}`}
        title={staleTip ?? lim?.tip ?? (manyAccounts ? t.accounts.noLimitsTip : t.statusBar.usageTip)}
        onClick={() => useUi.getState().set({ system: 'usage' })}
        data-testid="status-usage"
        aria-label={lim?.text}
      >
        {lim && lim.severity !== 'normal' ? (
          <TriangleAlert size={13} className={limColor} aria-hidden />
        ) : (
          <Gauge size={13} aria-hidden />
        )}
        {lim ? (
          <span className="flex items-center gap-2.5">
            {lim.bars.map((b) => (
              <LimitMeter key={b.label} b={b} />
            ))}
          </span>
        ) : block && !manyAccounts ? (
          // ccusage counts every account's chats (they share ~/.claude/projects): no estimate when there are several
          t.statusBar.usageWindow(formatTokens(block.tokens), formatLeft(block.leftMin))
        ) : manyAccounts ? (
          t.accounts.noLimits
        ) : (
          t.statusBar.noUsage
        )}
      </button>
      <span className="flex-1" />
      <PcLinkIndicator className={item} />
      <span className="h-3 w-px bg-line" />
      <span className={`flex items-center gap-1.5 px-2 ${waiting ? 'font-medium text-st-waiting' : ''}`}>
        {waiting > 0 && <MessageCircleQuestion size={12} strokeWidth={2.2} aria-hidden />}
        {t.statusBar.sessions(sessions.length, waiting)}
      </span>
    </footer>
  );
}

const LEVEL = { normal: '', warning: 'font-medium text-st-waiting', critical: 'font-medium text-st-error' };

/** «5 ч ▬▬▭▭ 34%»: the fill takes the text color, so it follows hover, offline and the limit's level */
function LimitMeter({ b }: { b: StatusBarLimit }) {
  return (
    <span className={`flex items-center gap-1 ${LEVEL[b.severity]}`} data-limit={b.label}>
      {b.label}
      <span className="relative h-1 w-8 overflow-hidden rounded-full bg-line-strong" aria-hidden>
        <span
          className="absolute inset-y-0 left-0 rounded-full bg-current"
          style={{ width: `${Math.min(100, Math.max(0, b.percent))}%` }}
        />
      </span>
      {formatPct(b.percent)}
    </span>
  );
}
