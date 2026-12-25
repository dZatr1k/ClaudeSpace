import './styles.css';
import './lib/canvasFont';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import type { Tab, Workspace } from '@shared/model';
import { App } from './App';
import { agent, invoke, on } from './bridge';
import { t } from './i18n/ru';
import { formatDuration } from './lib/format';
import {
  applyOptionsToAll,
  createHandle,
  loadTermFont,
  remeasureAll,
  wireTerminals,
} from './components/Terminal/controller';
import { wireNotifications } from './notifier';
import { wireAskpass } from './askpass';
import { needsUsageEstimate } from './lib/accounts';
import { wireSearch } from './lib/chatSearch';
import { startSpinner } from './lib/spinner';
import { useConn } from './stores/conn';
import { usePcLink } from './stores/pclink';
import { usePorts } from './stores/ports';
import { useUpdate } from './stores/update';
import { PortAnnouncer } from './lib/portsNotify';
import { openVmPort, wireOpenUrl } from './lib/ports';
import { useData } from './stores/data';
import { useTabs } from './stores/tabs';
import { defaultLayout, useUi } from './stores/ui';
import uiCatalog from 'virtual:ui-catalog';
import { knownCommands, wireUiStats } from './lib/uiStats';
import { getCommands } from './commands';
import { HOTKEY_LABELS } from './keymap';

function applyTheme() {
  const s = useUi.getState().settings;
  const pref = s?.appearance.theme ?? 'system';
  const dark =
    pref === 'system' ? window.matchMedia('(prefers-color-scheme: dark)').matches : pref === 'dark';
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  document.documentElement.style.setProperty('--ui-font', `${s?.appearance.uiFontSize ?? 13}px`);
  if (useUi.getState().dark !== dark) {
    useUi.getState().set({ dark });
    applyOptionsToAll();
  }
}

// a file dropped outside a terminal must not make Chromium open it (terminals handle their own drops)
window.addEventListener('dragover', (e) => e.preventDefault());
window.addEventListener('drop', (e) => e.preventDefault());

async function init() {
  const [settings, appInfo, ws, snap, conn, pcl] = await Promise.all([
    invoke('settings.get'),
    invoke('app.info'),
    invoke('workspace.get'),
    invoke('snapshot.get'),
    invoke('conn.state'),
    invoke('pclink.state'),
  ]);
  usePcLink.getState().set(pcl);
  on('pclink.state', (s) => usePcLink.getState().set(s));
  usePorts.getState().set(await invoke('ports.state'));
  useUpdate.getState().set(await invoke('update.state'));
  on('update.state', (s) => useUpdate.getState().set(s));
  on('ports.state', (f) => usePorts.getState().set(f));
  // a new dev server in a project with an open session: offer to open it (BACKLOG 10, lib/portsNotify.ts)
  const announcer = new PortAnnouncer(
    (x) => {
      if (!useUi.getState().settings?.ports.notifyNew) return;
      useUi.getState().toast(
        t.ports.newPort(x.port, x.name ?? '?', x.project ?? ''),
        'info',
        {
          label: t.ports.open,
          run: () => void openVmPort(x.port),
        },
        12000,
      );
    },
    () => useData.getState(),
  );
  useData.subscribe((d, p) => {
    if (d.ports !== p.ports) announcer.update(d.ports, d.sessions);
  });
  useConn.subscribe((c) => {
    if (c.state.kind !== 'online') announcer.reset();
  });
  useUi.getState().set({ settings, appInfo });
  applyTheme();
  // terminals must be measured with the real font, not a fallback (see loadTermFont)
  await loadTermFont(settings.terminal.fontFamily, settings.terminal.fontSize);
  document.fonts.addEventListener('loadingdone', () => remeasureAll());
  window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', applyTheme);
  useData.getState().loadSnapshot(snap);
  useConn.getState().set(conn);
  startSpinner();
  wireTerminals();
  wireNotifications();
  wireAskpass();
  wireOpenUrl();
  wireSearch();
  wireUiStats(uiCatalog);
  knownCommands([...Object.keys(HOTKEY_LABELS), ...getCommands().map((c) => c.id)]);

  // restore layout + tmux tabs (DESIGN §4.1); temporary tabs are not restored
  if (ws) {
    useUi.getState().setLayout({ ...defaultLayout, ...ws.layout });
    if (settings.startup.restoreTabs) {
      const tabs: Tab[] = ws.tabs
        .filter((x) => x.kind === 'tmux' && x.session)
        .map((x) => ({ ...x, term: conn.kind === 'online' ? 'connecting' : 'offline' }));
      for (const tab of tabs) createHandle(tab);
      useTabs
        .getState()
        .setAll(tabs, tabs.some((x) => x.id === ws.activeTabId) ? ws.activeTabId : (tabs[0]?.id ?? null));
      if (ws.split && ws.split !== 'single') useTabs.getState().restorePanes(ws.split, ws.panes ?? []);
    }
  }

  if (conn.kind === 'online')
    void agent('list_active').then(
      (r) => useData.getState().apply('active_changed', r),
      () => undefined,
    );

  on('settings.changed', (s) => {
    useUi.getState().set({ settings: s });
    applyTheme();
    applyOptionsToAll();
  });
  on('theme.dark', () => applyTheme());
  on('agent.event', ({ event, data }) => useData.getState().apply(event, data));
  let lostAt: number | null = null;
  on('conn.state', (s) => {
    const prev = useConn.getState().state;
    useConn.getState().set(s);
    if (prev.kind === 'online' && s.kind !== 'online') lostAt = Date.now();
    if (s.kind === 'online' && lostAt) {
      useUi.getState().toast(t.conn.restored(formatDuration(Date.now() - lostAt)), 'success');
      lostAt = null;
    }
  });

  // ccusage's estimate for the status bar, asked only while the bar would show it (needsUsageEstimate): every run
  // reads all the transcripts on the VM, gigabytes of them. On connect and every 5 minutes while the window is
  // shown. A reconnect takes the agent's cached result if it is under 5 minutes old, and a hidden window (tray,
  // minimized) asks nothing until it is shown again.
  const USAGE_EVERY = 5 * 60_000;
  const refreshUsage = (maxAge?: number) => {
    const { accounts, limits } = useData.getState();
    if (useConn.getState().state.kind !== 'online' || !needsUsageEstimate(accounts, limits)) return;
    agent('usage', maxAge === undefined ? {} : { maxAge }).then(
      (u) => useData.getState().setUsage(u),
      () => undefined,
    );
  };
  const usageStale = () => Date.now() - (useData.getState().usage?.at ?? 0) >= USAGE_EVERY;
  // subscription limits (BACKLOG 24): one small request to Anthropic through the agent's limits.py, cached by the
  // agent for a minute, so the PC and the phone together ask at most once a minute. Every 2 minutes while shown.
  const LIMITS_EVERY = 2 * 60_000;
  // every account's limits (BACKLOG 23-24), one after another: each check is a limits.py process on the VM
  let limitsRun: Promise<void> | null = null;
  const readLimits = async () => {
    const list = await agent('accounts', {}).catch(() => null);
    if (list) useData.getState().setAccounts(list);
    const ids = (list ?? useData.getState().accounts)?.accounts.map((a) => a.id) ?? ['main'];
    for (const id of ids) {
      const l = await agent('limits', { maxAge: 60, account: id }).catch(() => null);
      if (l) useData.getState().setLimits(l, id);
    }
  };
  const refreshLimits = (): Promise<void> => {
    if (useConn.getState().state.kind !== 'online') return Promise.resolve();
    limitsRun ??= readLimits().finally(() => {
      limitsRun = null;
    });
    return limitsRun;
  };
  const limitsStale = () => Date.now() - (useData.getState().limits?.checkedAt ?? 0) >= LIMITS_EVERY;
  // limits first: they decide whether ccusage has to run at all
  const refreshBoth = () => void refreshLimits().then(() => refreshUsage(USAGE_EVERY / 1000));
  useConn.subscribe((c, p) => {
    if (c.state.kind === 'online' && p.state.kind !== 'online') refreshBoth();
  });
  refreshBoth();
  setInterval(() => {
    if (!document.hidden) refreshUsage();
  }, USAGE_EVERY);
  setInterval(() => {
    if (!document.hidden) void refreshLimits();
  }, LIMITS_EVERY);
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && usageStale()) refreshUsage();
    if (!document.hidden && limitsStale()) void refreshLimits();
  });

  // persist workspace (debounced in main)
  const save = () => {
    const { tabs, activeId, split, panes } = useTabs.getState();
    const w: Workspace = {
      version: 1,
      tabs: tabs
        .filter((x) => x.kind === 'tmux')
        .map(({ id, kind, session, chatId, cwd, title }) => ({ id, kind, session, chatId, cwd, title })),
      activeTabId: activeId,
      split,
      panes: split === 'single' ? [] : panes,
      layout: useUi.getState().layout,
      window: null,
    };
    void invoke('workspace.save', w);
  };
  useTabs.subscribe(save);
  useUi.subscribe((s, p) => {
    if (s.layout !== p.layout) save();
  });

  createRoot(document.getElementById('root') as HTMLElement).render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
}

void init();
