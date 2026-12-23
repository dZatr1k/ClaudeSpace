import {
  ChartColumn,
  BookText,
  Columns2,
  LayoutGrid,
  Rows2,
  Square,
  LoaderCircle,
  Monitor,
  Search,
  Settings as SettingsIcon,
  TriangleAlert,
  WifiOff,
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import * as A from '../../actions';
import { invoke } from '../../bridge';
import { openClaudeScreen } from '../Overlays/ClaudeScreen';
import type { SplitMode } from '../../lib/panes';
import { SPLIT_MODES } from '../../lib/panes';
import { t } from '../../i18n/ru';
import { formatAgo } from '../../lib/format';
import { useConn } from '../../stores/conn';
import { useData } from '../../stores/data';
import { useTabs } from '../../stores/tabs';
import { useUi } from '../../stores/ui';
import { Button, IconButton, Kbd } from '../ui/Button';
import { DropdownMenu } from '../ui/Menu';

function useNow(ms = 1000) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(id);
  }, [ms]);
  return now;
}

/** Connection state as shape + colour (DESIGN §5.2): dot · spinning ring · WifiOff · triangle. */
export function ConnDot({ withLabel = false, size = 12 }: { withLabel?: boolean; size?: number }) {
  const s = useConn((c) => c.state);
  const label =
    s.kind === 'online'
      ? t.conn.online
      : s.kind === 'connecting'
        ? t.conn.connecting
        : s.kind === 'needs-user'
          ? t.conn.needsUser
          : s.kind === 'idle'
            ? t.conn.idle
            : t.conn.offline;
  const icon =
    s.kind === 'online' ? (
      <span className="inline-block h-2 w-2 rounded-full bg-st-idle" />
    ) : s.kind === 'connecting' ? (
      <LoaderCircle size={size} strokeWidth={2.2} className="anim-spin text-st-waiting" aria-hidden />
    ) : s.kind === 'needs-user' ? (
      <TriangleAlert size={size} strokeWidth={2.2} className="text-st-waiting" aria-hidden />
    ) : (
      <WifiOff size={size} strokeWidth={2.2} className="text-st-error" aria-hidden />
    );
  return (
    <span className="inline-flex items-center gap-1.5" data-conn={s.kind}>
      <span
        className="inline-flex items-center justify-center"
        style={{ width: size, height: size }}
        role="img"
        aria-label={label}
      >
        {icon}
      </span>
      {withLabel && <span>{label}</span>}
    </span>
  );
}

export function ConnPopover({
  onClose,
  where = 'title',
}: {
  onClose: () => void;
  where?: 'title' | 'status';
}) {
  const s = useConn((c) => c.state);
  const hello = useData((d) => d.hello);
  const dev = useUi((u) => !!u.appInfo?.dev);
  const now = useNow();
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const h = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) onClose();
    };
    const k = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('mousedown', h);
    window.addEventListener('keydown', k);
    return () => {
      window.removeEventListener('mousedown', h);
      window.removeEventListener('keydown', k);
    };
  }, [onClose]);
  return (
    <div
      ref={ref}
      role="dialog"
      aria-label={t.conn.title}
      className={`anim-slide-l no-drag absolute left-2 z-50 ${where === 'title' ? 'top-10' : 'bottom-8'} w-72 rounded-[10px] border border-line-strong bg-elevated p-4 text-[12px] text-fg shadow-pop`}
    >
      <div className="mb-2 flex items-center gap-2 text-[14px] font-semibold">
        <ConnDot withLabel size={14} />
      </div>
      <div className="space-y-1 text-muted">
        <div className="mono text-fg">
          {s.kind === 'online' ? s.host : hello ? `${hello.user}@${hello.host}` : '?'}
        </div>
        {s.kind === 'online' && (
          <>
            <div className="tnum">{t.conn.rtt(s.rttMs)}</div>
            <div className="tnum">{t.conn.since(formatAgo(s.since, now))}</div>
            <div>{t.conn.agent(s.agent)}</div>
          </>
        )}
        {s.kind === 'offline' && (
          <>
            <div className="text-st-error">{s.error}</div>
            <div className="tnum">{t.conn.retryIn(Math.max(0, Math.ceil((s.retryAt - now) / 1000)))}</div>
          </>
        )}
      </div>
      <div className="mt-3 flex flex-wrap gap-2">
        <Button data-ui="conn.reconnect" small onClick={() => void invoke('conn.retryNow')}>
          {t.conn.reconnect}
        </Button>
        <Button
          data-ui="conn.disconnect"
          small
          variant="ghost"
          onClick={() => void invoke('conn.disconnect')}
        >
          {t.conn.disconnect}
        </Button>
      </div>
      {dev && (
        <div className="mt-2 flex flex-col gap-1 border-t border-line pt-2">
          <button
            data-ui="conn.debugDrop"
            className="text-left text-faint hover:text-fg hover:underline"
            onClick={() => void invoke('conn.debugDrop')}
          >
            {t.conn.debugDrop}
          </button>
          <button
            data-ui="conn.debugFreeze"
            className="text-left text-faint hover:text-fg hover:underline"
            onClick={() => void invoke('conn.debugFreeze')}
          >
            {t.conn.debugFreeze}
          </button>
        </div>
      )}
    </div>
  );
}

const SPLIT_ICON: Record<SplitMode, typeof Square> = {
  single: Square,
  cols: Columns2,
  rows: Rows2,
  grid: LayoutGrid,
};

/** split view: one tab, two side by side, two stacked, four (lib/panes.ts) */
function SplitMenu() {
  const split = useTabs((s) => s.split);
  const Icon = SPLIT_ICON[split];
  return (
    <DropdownMenu
      align="end"
      items={[
        ...SPLIT_MODES.map((m) => {
          const I = SPLIT_ICON[m];
          return {
            uiId: 'menu.split.mode',
            label: t.split.modes[m] ?? m,
            icon: <I size={13} />,
            hint: m === split ? '✓' : undefined,
            run: () => useTabs.getState().setSplit(m),
          };
        }),
        'sep' as const,
        {
          uiId: 'menu.split.next',
          label: t.split.next,
          hint: 'Ctrl+Alt+→',
          disabled: split === 'single',
          run: () => useTabs.getState().cyclePane(1),
        },
      ]}
      trigger={
        <button
          data-ui="titlebar.split"
          type="button"
          title={t.split.menu}
          aria-label={t.split.menu}
          data-testid="split-menu"
          className="no-drag flex h-7 items-center rounded-[6px] px-1.5 text-muted transition-colors duration-100 hover:bg-hover hover:text-fg active:bg-selected"
        >
          <Icon size={15} aria-hidden />
        </button>
      }
    />
  );
}

export function TitleBar() {
  const [pop, setPop] = useState(false);
  const platform = window.cs?.platform ?? 'win32';
  return (
    <header
      data-ui-area="titlebar"
      className="drag relative flex h-9 shrink-0 items-center justify-between bg-surface pl-2"
      style={{ paddingRight: platform === 'darwin' ? 8 : 140 }}
    >
      <div className="flex h-9 items-center gap-2 pr-2">
        <button
          data-ui="titlebar.conn"
          className="no-drag flex h-7 items-center gap-2 rounded-[6px] px-2 hover:bg-hover active:bg-selected"
          onClick={() => setPop((p) => !p)}
          title={t.conn.title}
          aria-expanded={pop}
        >
          <span className="diamond text-[13px]" aria-hidden />
          <span className="text-[13px] font-semibold tracking-[-0.01em]">ClaudeSpace</span>
          <ConnDot />
        </button>
        {pop && <ConnPopover onClose={() => setPop(false)} />}
      </div>
      <div className="no-drag flex h-9 items-center gap-1 pl-2">
        <button
          data-ui="titlebar.palette"
          type="button"
          title={`${t.actions.palette} (Ctrl+K, Ctrl+Shift+P)`}
          aria-label={t.actions.palette}
          onClick={() => useUi.getState().set({ palette: true })}
          className="no-drag flex h-7 items-center gap-2 rounded-[6px] border border-line-strong bg-base pl-2 pr-1 text-[12px] text-muted transition-colors duration-100 hover:border-control hover:text-fg active:bg-hover"
        >
          <Search size={13} aria-hidden />
          <span className="hidden lg:inline">{t.actions.paletteTrigger}</span>
          <Kbd>Ctrl K</Kbd>
        </button>
        <SplitMenu />
        <IconButton
          data-ui="titlebar.usage"
          title={t.statusBar.usageTip}
          onClick={() => useUi.getState().set({ system: 'usage' })}
        >
          <ChartColumn size={15} aria-hidden />
          <span className="ml-1 hidden text-[12px] lg:inline">{t.claudeScreen.usageButton}</span>
        </IconButton>
        <IconButton
          data-ui="titlebar.claudeScreen"
          title={t.claudeScreen.open}
          onClick={() => openClaudeScreen()}
        >
          <BookText size={15} aria-hidden />
          <span className="ml-1 hidden text-[12px] md:inline">{t.claudeScreen.button}</span>
        </IconButton>
        <IconButton
          data-ui="titlebar.rdp"
          title={`${t.actions.rdp} (Ctrl+Alt+R)`}
          onClick={() => A.openRdp()}
        >
          <Monitor size={15} aria-hidden />
          <span className="ml-1 text-[12px]">RDP</span>
        </IconButton>
        <IconButton
          data-ui="titlebar.settings"
          title={`${t.actions.settings} (Ctrl+,)`}
          onClick={() => useUi.getState().set({ settingsOpen: 'connection' })}
        >
          <SettingsIcon size={15} aria-hidden />
        </IconButton>
      </div>
    </header>
  );
}
