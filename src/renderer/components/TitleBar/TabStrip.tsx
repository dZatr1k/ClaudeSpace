// The tabs' own row under the title bar (BACKLOG 27, DESIGN §3.1). In the title bar the tabs had what the buttons left
// over: 577 of 1440 px. Here they have the window's width: they narrow first, then the row scrolls.
import { ChevronDown, GitBranch, Plus, SquareTerminal, X } from 'lucide-react';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { RefObject } from 'react';
import type { Tab, UiStatus } from '@shared/model';
import * as A from '../../actions';
import { t } from '../../i18n/ru';
import { describeTab, tabDetails, useTabData } from '../../lib/tabInfo';
import type { TabInfo } from '../../lib/tabInfo';
import { useTabs } from '../../stores/tabs';
import { useUi } from '../../stores/ui';
import { tabMenu } from '../menus';
import { AccountBadge } from '../ui/AccountBadge';
import { IconButton } from '../ui/Button';
import { ContextMenu, DropdownMenu } from '../ui/Menu';
import type { MenuEntry } from '../ui/Menu';
import { StatusIcon } from '../ui/StatusIcon';

/** width of the faded edge: the sign that the row goes on there */
const FADE = 20;

interface StripView {
  /** ids of the tabs that are not on screen in full */
  hidden: string[];
  left: boolean;
  right: boolean;
}

/** Keeps the active tab in view and says which tabs do not fit. */
function useStripView(
  row: RefObject<HTMLDivElement | null>,
  strip: RefObject<HTMLDivElement | null>,
  activeId: string | null,
  order: string,
): StripView & { measure: () => void } {
  const [view, setView] = useState<StripView>({ hidden: [], left: false, right: false });
  const measure = useCallback(() => {
    const el = strip.current;
    if (!el) return;
    const box = el.getBoundingClientRect();
    const next: StripView = {
      hidden: [...el.querySelectorAll<HTMLElement>('[data-tab-id]')]
        .filter((x) => {
          const r = x.getBoundingClientRect();
          return r.left < box.left - 1 || r.right > box.right + 1;
        })
        .map((x) => x.dataset.tabId ?? ''),
      left: el.scrollLeft > 1,
      right: el.scrollLeft + el.clientWidth < el.scrollWidth - 1,
    };
    setView((p) =>
      p.left === next.left && p.right === next.right && p.hidden.join() === next.hidden.join() ? p : next,
    );
  }, [strip]);
  const reveal = useCallback(() => {
    strip.current
      ?.querySelector('[aria-selected="true"]')
      ?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    measure();
  }, [strip, measure]);

  useLayoutEffect(reveal, [reveal, activeId, order]);

  // the window got another width: the active tab must stay in view
  useEffect(() => {
    if (!row.current) return;
    const o = new ResizeObserver(reveal);
    o.observe(row.current);
    return () => o.disconnect();
  }, [row, reveal]);

  // a tab got another name or badge: only count again, the user may have scrolled elsewhere
  useEffect(() => {
    const o = new ResizeObserver(measure);
    strip.current?.querySelectorAll('[data-tab-id]').forEach((x) => o.observe(x));
    return () => o.disconnect();
  }, [strip, measure, order]);

  return { ...view, measure };
}

function TabIcon({ tab, status }: { tab: Tab; status: UiStatus }) {
  if (tab.kind === 'tmux') return <StatusIcon status={status} />;
  const I = tab.kind === 'lazygit' ? GitBranch : SquareTerminal;
  return <I size={14} className="shrink-0 text-st-none" aria-hidden />;
}

function TabButton({
  tab,
  index,
  active,
  info,
  detail,
}: {
  tab: Tab;
  index: number;
  active: boolean;
  info: TabInfo;
  detail: string | null;
}) {
  const { status } = info;
  const accTip = info.account ? t.accounts.sessionAccount(info.account.name) : null;
  const tip = [info.title, info.chatTitle, info.path, accTip, t.status[status] || null].filter(Boolean);
  return (
    <ContextMenu items={() => tabMenu(tab)}>
      <div
        data-ui="titlebar.tab"
        role="tab"
        aria-selected={active}
        data-tab={tab.session ?? tab.title}
        data-tab-id={tab.id}
        title={[...new Set(tip)].join('\n')}
        draggable
        onDragStart={(e) => e.dataTransfer.setData('text/x-cs-tab', String(index))}
        onDragOver={(e) => e.preventDefault()}
        onDrop={(e) => {
          const from = Number(e.dataTransfer.getData('text/x-cs-tab'));
          if (!Number.isNaN(from) && from !== index) useTabs.getState().move(from, index);
        }}
        onMouseDown={(e) => {
          if (e.button === 1) {
            e.preventDefault();
            A.closeTab(tab.id);
          }
        }}
        onClick={() => A.focusTab(tab.id)}
        // scroll-mx: a revealed tab stops clear of the faded edge
        className={`no-drag group relative flex h-[31px] max-w-[220px] scroll-mx-6 items-center gap-1.5 rounded-t-[6px] pl-2.5 pr-1.5 text-[13px] transition-colors duration-100 ${active ? `${detail ? 'min-w-[168px]' : 'min-w-[120px]'} bg-base font-medium text-fg` : `${detail ? 'min-w-[128px]' : 'min-w-[76px]'} text-muted hover:bg-hover hover:text-fg`} ${status === 'waiting' && !active ? 'text-fg' : ''}`}
      >
        {active && <span className="absolute inset-x-1.5 top-0 h-[2px] rounded-b bg-accent" />}
        <TabIcon tab={tab} status={status} />
        <span className={`truncate ${detail ? 'max-w-[50%] shrink-0' : 'min-w-0'}`}>{info.title}</span>
        {detail && <span className="min-w-0 truncate font-normal text-faint">· {detail}</span>}
        {info.account && accTip && <AccountBadge a={info.account} label={accTip} />}
        {/* room for ×: the first thing an inactive tab gives up when the row is tight, × then covers the name's end */}
        <span className={`-ml-1.5 w-[22px] ${active ? 'shrink-0' : 'min-w-0 shrink-[9999]'}`} aria-hidden />
        <button
          data-ui="titlebar.tab.close"
          aria-label={t.actions.closeTab}
          className={`absolute right-1.5 top-1/2 -translate-y-1/2 rounded-[4px] p-0.5 text-muted hover:bg-selected hover:text-fg ${active ? '' : 'bg-hover opacity-0 focus-visible:opacity-100 group-hover:opacity-100'}`}
          onClick={(e) => {
            e.stopPropagation();
            A.closeTab(tab.id);
          }}
        >
          <X size={12} aria-hidden />
        </button>
      </div>
    </ContextMenu>
  );
}

export function TabStrip() {
  const tabs = useTabs((s) => s.tabs);
  const activeId = useTabs((s) => s.activeId);
  const data = useTabData();
  const infos = tabs.map((tab) => describeTab(tab, data));
  const details = tabDetails(tabs.map((tab, i) => ({ ...infos[i]!, session: tab.session })));
  const rowRef = useRef<HTMLDivElement>(null);
  const stripRef = useRef<HTMLDivElement>(null);
  const { hidden, left, right, measure } = useStripView(
    rowRef,
    stripRef,
    activeId,
    tabs.map((x) => x.id).join(),
  );
  const waiting = tabs.filter((x, i) => hidden.includes(x.id) && infos[i]?.status === 'waiting').length;
  const menuTip = [
    t.tabs.menu,
    hidden.length ? t.tabs.hidden(hidden.length) : null,
    waiting ? t.tabs.hiddenWaiting(waiting) : null,
  ]
    .filter(Boolean)
    .join('\n');
  const mask =
    left || right
      ? `linear-gradient(to right, transparent, #000 ${left ? FADE : 0}px, #000 calc(100% - ${right ? FADE : 0}px), transparent)`
      : undefined;

  const items: MenuEntry[] = [
    {
      uiId: 'menu.new.chatDialog',
      label: t.actions.newChatDots,
      hint: 'Ctrl+Shift+T',
      run: () => useUi.getState().set({ dialog: { kind: 'newChat' } }),
    },
    {
      uiId: 'menu.new.shellHome',
      label: t.actions.shellHome,
      run: () => A.openTemp('shell', A.homeDir()),
    },
    {
      uiId: 'menu.new.lazygit',
      label: t.actions.lazygit,
      hint: 'Ctrl+Shift+G',
      disabled: !A.activeCwd(),
      run: () => A.openTemp('lazygit', A.activeCwd() ?? A.homeDir()),
    },
    ...(tabs.length ? (['sep'] as const) : []),
    ...tabs.map((tab, i) => ({
      uiId: 'menu.new.focusTab',
      label: [infos[i]!.title, details[i]].filter(Boolean).join(' · '),
      icon: <TabIcon tab={tab} status={infos[i]!.status} />,
      note: t.status[infos[i]!.status],
      checked: tab.id === activeId,
      run: () => A.focusTab(tab.id),
    })),
  ];

  return (
    <div
      ref={rowRef}
      data-ui-area="titlebar"
      data-testid="tab-row"
      // the empty space after the tabs moves the window, like the title bar
      className="drag flex h-8 shrink-0 items-end border-b border-line bg-surface pl-1"
    >
      <div
        ref={stripRef}
        role="tablist"
        aria-label={t.tabs.list}
        className="no-drag flex min-w-0 items-end gap-0.5 overflow-x-auto overflow-y-hidden"
        style={{ scrollbarWidth: 'none', maskImage: mask }}
        onScroll={measure}
        onWheel={(e) => {
          if (stripRef.current) stripRef.current.scrollLeft += e.deltaY;
        }}
      >
        {tabs.map((tab, i) => (
          <TabButton
            key={tab.id}
            tab={tab}
            index={i}
            active={tab.id === activeId}
            info={infos[i]!}
            detail={details[i] ?? null}
          />
        ))}
      </div>
      {/* a fixed width: the count coming and going must not change the width the tabs have */}
      <div className="flex h-[31px] w-[92px] shrink-0 items-center pl-0.5">
        <IconButton
          data-ui="titlebar.newChat"
          title={`${t.actions.newChat} (Ctrl+Shift+N)`}
          onClick={() => A.newChatHere()}
          disabled={!data.online}
        >
          <Plus size={15} aria-hidden />
        </IconButton>
        <DropdownMenu
          trigger={
            <button
              data-ui="titlebar.newMenu"
              data-testid="tab-list"
              className="no-drag flex h-6 items-center gap-1 rounded-[6px] px-1 text-muted hover:bg-hover hover:text-fg active:bg-selected"
              aria-label={menuTip}
              title={menuTip}
            >
              {waiting > 0 && <StatusIcon status="waiting" size={13} />}
              {hidden.length > 0 && <span className="tnum text-[11px]">{hidden.length}</span>}
              <ChevronDown size={12} aria-hidden />
            </button>
          }
          items={items}
        />
      </div>
    </div>
  );
}
