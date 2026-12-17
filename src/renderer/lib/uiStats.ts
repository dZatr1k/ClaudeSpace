// UI usage stats (BACKLOG 26), the window's side: clicks on controls with `data-ui`, commands from the palette and
// hotkeys, screens and panels opened. Main keeps the counters (src/main/uiStats.ts) and decides whether to count.
import type { WorkspaceLayout } from '@shared/model';
import type { UiSource } from '@shared/uiStats';
import { invoke } from '../bridge';
import type { ClaudeSection, Dialog, SettingsSection, SystemSection, Viewer } from '../stores/ui';
import { useUi } from '../stores/ui';

/** controls a click on which should have an id: a click there without one is counted as `unlabeled.<area>` */
const CONTROL =
  'button, [role="button"], [role="menuitem"], [role="tab"], [role="switch"], input[type="checkbox"], input[type="radio"], a[href], select';

export function countUi(id: string, source: UiSource): void {
  void invoke('stats.hit', { id, source }).catch(() => undefined);
}

/** a command of the registry (commands.ts) or a hotkey action (keymap.ts) */
export function countCommand(id: string, source: UiSource): void {
  // tab.goto.1…8 are one action
  countUi(`cmd.${id.replace(/^tab\.goto\.\d+$/, 'tab.goto')}`, source);
}

/** what a click counts as: the nearest `data-ui`, nothing for elements counted elsewhere, or a gap in the marking */
export function clickId(target: Element | null): string | null {
  const el = target?.closest('[data-ui], [data-ui-counted]');
  if (el) return el.getAttribute('data-ui') || null;
  const control = target?.closest(CONTROL);
  if (!control) return null;
  const area = control.closest('[data-ui-area]')?.getAttribute('data-ui-area') ?? 'window';
  return `unlabeled.${area}`;
}

// every screen, panel and dialog that can be opened: Record<…> keeps the lists complete when a kind is added
const SETTINGS: Record<SettingsSection, 1> = {
  connection: 1,
  pclink: 1,
  sudo: 1,
  appearance: 1,
  terminal: 1,
  notifications: 1,
  startup: 1,
  integrations: 1,
  about: 1,
};
const SYSTEM: Record<SystemSection, 1> = { usage: 1, accounts: 1, doctor: 1, resources: 1 };
const CLAUDE: Record<ClaudeSection, 1> = {
  instructions: 1,
  memory: 1,
  mcp: 1,
  skills: 1,
  plugins: 1,
  hooks: 1,
};
const DIALOGS: Record<Dialog['kind'], 1> = {
  confirm: 1,
  prompt: 1,
  info: 1,
  newChat: 1,
  addAccount: 1,
  editAccount: 1,
  accountLogin: 1,
  createProject: 1,
  moveProject: 1,
  newTask: 1,
  clone: 1,
  paste: 1,
};
const VIEWERS: Record<Viewer['kind'], 1> = { file: 1, diff: 1, commit: 1 };
const RIGHT: Record<WorkspaceLayout['rightTab'], 1> = { info: 1, files: 1, git: 1, ports: 1 };
const SIDEBAR: Record<WorkspaceLayout['sidebarTab'], 1> = { projects: 1, chats: 1, archive: 1 };

export const VIEW_IDS: string[] = [
  'view.palette',
  'view.chatSearch',
  ...Object.keys(SETTINGS).map((k) => `view.settings.${k}`),
  ...Object.keys(SYSTEM).map((k) => `view.system.${k}`),
  ...Object.keys(CLAUDE).map((k) => `view.claude.${k}`),
  ...Object.keys(DIALOGS).map((k) => `view.dialog.${k}`),
  ...Object.keys(VIEWERS).map((k) => `view.viewer.${k}`),
  ...Object.keys(RIGHT).map((k) => `view.right.${k}`),
  ...Object.keys(SIDEBAR).map((k) => `view.sidebar.${k}`),
];

type UiState = ReturnType<typeof useUi.getState>;

/** the views open in a state, as ids */
export function openViews(s: UiState): Set<string> {
  const v = new Set<string>();
  if (s.palette) v.add('view.palette');
  if (s.chatSearch !== null) v.add('view.chatSearch');
  if (s.settingsOpen) v.add(`view.settings.${s.settingsOpen}`);
  if (s.system) v.add(`view.system.${s.system}`);
  if (s.claudeScreen) v.add(`view.claude.${s.claudeScreen.section}`);
  if (s.dialog) v.add(`view.dialog.${s.dialog.kind}`);
  if (s.viewer) v.add(`view.viewer.${s.viewer.kind}`);
  if (s.layout.rightOpen) v.add(`view.right.${s.layout.rightTab}`);
  if (s.layout.sidebarOpen) v.add(`view.sidebar.${s.layout.sidebarTab}`);
  return v;
}

let wired = false;
let buildIds: readonly string[] = [];
const sentCommands = new Set<string>();

function announce(): void {
  void invoke('stats.known', { ids: [...buildIds, ...VIEW_IDS] }).catch(() => undefined);
}

/** forget the counters on this PC and start again from today */
export async function resetUiStats(): Promise<void> {
  await invoke('stats.reset');
  sentCommands.clear();
  if (wired) announce();
}

/** start counting; `catalog`: the ids of the build (virtual:ui-catalog) */
export function wireUiStats(catalog: readonly string[]): void {
  if (wired) return;
  wired = true;
  buildIds = catalog;
  announce();
  document.addEventListener(
    'click',
    (e) => {
      const id = clickId(e.target instanceof Element ? e.target : null);
      if (id) countUi(id, 'click');
    },
    { capture: true },
  );
  // the views restored at start are not counted: only the ones opened while the app runs
  let open = openViews(useUi.getState());
  useUi.subscribe((s) => {
    const next = openViews(s);
    for (const id of next) if (!open.has(id)) countUi(id, 'open');
    open = next;
  });
}

/** commands seen in the palette: some exist only in a context (a project open, a model list) */
export function knownCommands(ids: readonly string[]): void {
  if (!wired) return;
  const fresh = ids.filter((id) => !sentCommands.has(id));
  if (!fresh.length) return;
  for (const id of fresh) sentCommands.add(id);
  void invoke('stats.known', { ids: fresh.map((id) => `cmd.${id}`) }).catch(() => undefined);
}
