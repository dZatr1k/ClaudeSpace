// User-level operations (parity with cc, DESIGN §2): used by the sidebar, palette, menus, hotkeys and dialogs.
import type { Account, Chat, Project, ProjectGroup, Session, Tab, TabKind } from '@shared/model';
import { AgentCallError, agent, invoke } from './bridge';
import { t } from './i18n/ru';
import { basename, shortPath } from './lib/format';
import { newId } from './lib/ids';
import { sessionStatus } from './lib/status';
import {
  closeChannel,
  createHandle,
  disposeHandle,
  getHandle,
  openChannel,
} from './components/Terminal/controller';
import { useConn } from './stores/conn';
import { useData } from './stores/data';
import { onLoginDone, startLogin } from './stores/login';
import { activeTab, useTabs } from './stores/tabs';
import { useUi } from './stores/ui';

const toast = (...a: Parameters<ReturnType<typeof useUi.getState>['toast']>) => useUi.getState().toast(...a);

function requireOnline(): boolean {
  if (useConn.getState().state.kind === 'online') return true;
  toast(t.toasts.offlineAction, 'error');
  return false;
}

function errText(e: unknown): string {
  return e instanceof AgentCallError ? e.message : (e as Error)?.message || String(e);
}

function chatTitleOf(sessionName: string): { title: string; chatId: string | null; cwd: string } {
  const d = useData.getState();
  const s = d.sessions.find((x) => x.name === sessionName);
  const c = s?.claude[0];
  const chat = c ? d.chats[c.chatId] : undefined;
  const cwd = chat?.project ?? s?.path ?? d.hello?.home ?? '~';
  return { title: sessionName, chatId: c?.chatId ?? null, cwd };
}

// ---------------------------------------------------------------- tabs
export function openTab(partial: Omit<Tab, 'id' | 'term'> & { id?: string }, activate = true): string {
  const tab: Tab = { ...partial, id: partial.id ?? newId(), term: 'connecting' };
  createHandle(tab);
  useTabs.getState().add(tab, activate);
  // the TerminalView mounts on the next frame; open the channel after it has a size
  requestAnimationFrame(() => requestAnimationFrame(() => void openChannel(tab.id)));
  return tab.id;
}

export function focusTab(id: string): void {
  useTabs.getState().activate(id);
  requestAnimationFrame(() => getHandle(id)?.term.focus());
}

/** Open a tmux session in a tab (or switch to the tab that already shows it). */
export function openSession(name: string, chatId?: string | null): string {
  const existing = useTabs.getState().tabs.find((x) => x.kind === 'tmux' && x.session === name);
  if (existing) {
    focusTab(existing.id);
    if (existing.term !== 'live' && existing.term !== 'connecting') void openChannel(existing.id);
    return existing.id;
  }
  const info = chatTitleOf(name);
  return openTab({ kind: 'tmux', session: name, chatId: chatId ?? info.chatId, cwd: info.cwd, title: name });
}

export function closeTab(id: string): void {
  const tab = useTabs.getState().tabs.find((x) => x.id === id);
  if (!tab) return;
  closeChannel(id);
  disposeHandle(id);
  useTabs.getState().remove(id);
  const ui = useUi.getState();
  if (tab.kind === 'tmux' && tab.term !== 'ended' && ui.settings && !ui.settings.hints.tabCloseShown) {
    toast(t.term.closeHint, 'info', undefined, 7000);
    void invoke('settings.set', { hints: { tabCloseShown: true } }).then((s) =>
      useUi.getState().set({ settings: s }),
    );
  }
}

export function closeActiveTab(): void {
  const tab = activeTab();
  if (tab) closeTab(tab.id);
}

export function openTemp(kind: Exclude<TabKind, 'tmux'>, cwd: string, extra: Partial<Tab> = {}): void {
  if (!requireOnline()) return;
  const name = basename(cwd) || '~';
  const title =
    kind === 'shell'
      ? `shell ${name}`
      : kind === 'clone'
        ? `clone ${basename(extra.dest ?? '')}`
        : `${kind} ${name}`;
  openTab({ kind, session: null, chatId: null, cwd, title, ...extra });
}

// ---------------------------------------------------------------- chats
/** account: a Claude Code account id (BACKLOG 23); absent: the current one (the agent decides) */
export async function newChat(cwd: string, account?: string): Promise<void> {
  if (!requireOnline()) return;
  try {
    const r = await agent('new_session', account ? { cwd, account } : { cwd });
    // the answer comes before active_changed: open the tab now
    openTab({ kind: 'tmux', session: r.session, chatId: null, cwd, title: r.session });
  } catch (e) {
    toast(errText(e), 'error');
  }
}

/** Main action of a chat: continue it, or go to the session where it already runs. */
export async function continueChat(chat: Chat): Promise<void> {
  if (chat.archived) return restoreChat(chat);
  if (chat.open) {
    if (!chat.open.session) {
      useUi.getState().set({ dialog: { kind: 'info', title: t.dialogs.outsideTmux(chat.open.pid ?? 0) } });
      return;
    }
    const id = openSession(chat.open.session, chat.id);
    if (chat.open.window && useConn.getState().state.kind === 'online')
      void agent('focus_window', { session: chat.open.session, window: chat.open.window }).catch(
        () => undefined,
      );
    focusTab(id);
    return;
  }
  if (!requireOnline()) return;
  if (!chat.project) {
    toast(t.toasts.chatFolderMissing, 'error');
    return;
  }
  try {
    const r = await agent('new_session', { cwd: chat.project, resume: chat.id });
    openTab({ kind: 'tmux', session: r.session, chatId: chat.id, cwd: chat.project, title: r.session });
  } catch (e) {
    if (e instanceof AgentCallError && e.code === 'chat_open') {
      const d = e.payload.data as { session?: string | null; pid?: number } | undefined;
      if (d?.session) openSession(d.session, chat.id);
      else useUi.getState().set({ dialog: { kind: 'info', title: t.dialogs.outsideTmux(d?.pid ?? 0) } });
    } else toast(errText(e), 'error');
  }
}

// ---------------------------------------------------------------- Claude Code accounts (BACKLOG 23)
export async function refreshAccounts(fresh = false): Promise<void> {
  const list = await agent('accounts', fresh ? { maxAge: 0 } : {});
  useData.getState().setAccounts(list);
}

export async function refreshLimitsOf(account: string): Promise<void> {
  const l = await agent('limits', { account, maxAge: 0 }).catch(() => null);
  if (l) useData.getState().setLimits(l, account);
}

onLoginDone((a) => {
  void refreshAccounts(true).catch(() => undefined);
  void refreshLimitsOf(a.id);
});

export async function setCurrentAccount(id: string): Promise<void> {
  if (!requireOnline()) return;
  try {
    const list = await agent('account_current', { account: id });
    useData.getState().setAccounts(list);
    const a = list.accounts.find((x) => x.id === id);
    toast(t.accounts.switched(a?.name ?? id), 'success');
    if (!useData.getState().limitsBy[id]) void refreshLimitsOf(id);
  } catch (e) {
    toast(errText(e), 'error');
  }
}

export function openAccountLogin(id: string): void {
  if (!requireOnline()) return;
  void startLogin(id);
  useUi.getState().set({ dialog: { kind: 'accountLogin' } });
}

export function editAccount(a: Account): void {
  if (!requireOnline()) return;
  useUi.getState().set({ dialog: { kind: 'editAccount', account: a.id } });
}

export function removeAccount(a: Account): void {
  useUi.getState().set({
    dialog: {
      kind: 'confirm',
      title: t.accounts.removeTitle(a.name),
      body: t.accounts.removeBody(a.dir),
      confirm: t.accounts.removeConfirm,
      onConfirm: () => {
        if (!requireOnline()) return;
        agent('account_remove', { account: a.id }).then(
          (list) => {
            useData.getState().setAccounts(list);
            toast(t.accounts.removed(a.name), 'success');
          },
          (e: unknown) => toast(errText(e), 'error'),
        );
      },
    },
  });
}

export async function archiveChat(chat: Chat): Promise<void> {
  if (!requireOnline()) return;
  try {
    const r = await agent('archive_chat', { chatId: chat.id });
    useData.getState().apply('chats_changed', { upsert: [r.chat] });
    toast(
      t.toasts.archived(chat.title),
      'info',
      { label: t.toasts.undo, run: () => void restoreChat(r.chat) },
      5000,
    );
  } catch (e) {
    toast(e instanceof AgentCallError && e.code === 'chat_open' ? t.toasts.closeFirst : errText(e), 'error');
  }
}

export async function restoreChat(chat: Chat): Promise<void> {
  if (!requireOnline()) return;
  try {
    const r = await agent('restore_chat', { chatId: chat.id });
    useData.getState().apply('chats_changed', { upsert: [r.chat] });
    toast(t.toasts.restored(chat.title), 'success');
  } catch (e) {
    toast(errText(e), 'error');
  }
}

export function renameChat(chat: Chat): void {
  useUi.getState().set({
    dialog: {
      kind: 'prompt',
      title: t.dialogs.renameChat,
      hint: t.dialogs.renameChatHint,
      value: chat.titleSource === 'alias' ? chat.title : '',
      placeholder: chat.title,
      confirm: t.actions.save,
      onSubmit: async (v) => {
        try {
          const r = await agent('rename_chat', { chatId: chat.id, title: v.trim() || null });
          useData.getState().apply('chats_changed', { upsert: [r.chat] });
        } catch (e) {
          toast(errText(e), 'error');
        }
      },
    },
  });
}

// ---------------------------------------------------------------- sessions
export function renameSession(name: string): void {
  useUi.getState().set({
    dialog: {
      kind: 'prompt',
      title: t.dialogs.renameSession,
      value: name,
      confirm: t.actions.save,
      onSubmit: async (v) => {
        if (!v.trim() || v.trim() === name || !requireOnline()) return;
        try {
          const r = await agent('rename_session', { session: name, name: v.trim() });
          const { tabs, update } = useTabs.getState();
          for (const tab of tabs)
            if (tab.session === name) update(tab.id, { session: r.session, title: r.session });
        } catch (e) {
          toast(errText(e), 'error');
        }
      },
    },
  });
}

export function killSession(name: string): void {
  const s = useData.getState().sessions.find((x) => x.name === name);
  const status = s ? sessionStatus(s).raw : null;
  useUi.getState().set({
    dialog: {
      kind: 'confirm',
      title: t.dialogs.killTitle(name),
      danger: status === 'busy' ? t.dialogs.killBusy : status === 'shell' ? t.dialogs.killShell : undefined,
      confirm: t.actions.killSession,
      onConfirm: async () => {
        if (!requireOnline()) return;
        try {
          await agent('kill_session', { session: name });
          // the tab closes by itself: its channel ends and the session is gone
          for (const tab of useTabs.getState().tabs)
            if (tab.kind === 'tmux' && tab.session === name) closeTab(tab.id);
        } catch (e) {
          toast(errText(e), 'error');
        }
      },
    },
  });
}

export function detachSessionTab(name: string): void {
  for (const tab of useTabs.getState().tabs)
    if (tab.kind === 'tmux' && tab.session === name) closeTab(tab.id);
}

// ---------------------------------------------------------------- projects
/** Main action of a project: go to its live Claude session, or start a new chat. */
export function projectMain(p: Project): void {
  if (p.liveSession) openSession(p.liveSession);
  else void newChat(p.path);
}

export function openVsCode(path: string): void {
  void invoke('launch.vscode', { path }).then((r) => {
    if (!r.ok) toast(r.error ?? 'VS Code', 'error');
  });
}

export function openRdp(): void {
  void invoke('launch.rdp').then((r) => {
    if (r.ok) toast(t.toasts.rdpStart);
    else if (r.notConfigured)
      toast(
        t.toasts.rdpNotConfigured,
        'info',
        { label: t.toasts.configure, run: () => useUi.getState().set({ settingsOpen: 'integrations' }) },
        8000,
      );
    else toast(r.error ?? 'RDP', 'error', undefined, 6000);
  });
}

export async function createProject(path: string, gitInit: boolean): Promise<Project | null> {
  if (!requireOnline()) return null;
  try {
    const r = await agent('create_project', { path, gitInit });
    toast(t.toasts.created(r.project.name), 'success');
    return r.project;
  } catch (e) {
    toast(errText(e), 'error');
    return null;
  }
}

/** Rename / move a project folder with its chats (BACKLOG 22). Re-points the selection and the expanded row to the
 * new path. Errors are returned (not toasted) so the dialog can show what blocks the move. */
export async function moveProject(
  from: string,
  to: string,
): Promise<{ ok: true; project: Project } | { ok: false; error: AgentCallError | Error }> {
  if (!requireOnline()) return { ok: false, error: new Error(t.toasts.offlineAction) };
  try {
    const r = await agent('project_move', { from, to });
    const p = r.project.path;
    const ui = useUi.getState();
    const sel = ui.selection;
    if (sel?.kind === 'project' && sel.path === from) ui.setSelection({ kind: 'project', path: p });
    const open = ui.expanded[from];
    if (open !== undefined) {
      const { [from]: _old, ...rest } = ui.expanded;
      ui.set({ expanded: { ...rest, [p]: open } });
    }
    toast(t.toasts.moved(shortPath(p, homeDir()), r.chats), 'success');
    if (r.warnings.length) toast(t.toasts.movedWarnings(r.warnings.join('; ')), 'error', undefined, 12000);
    return { ok: true, project: r.project };
  } catch (e) {
    return { ok: false, error: e as Error };
  }
}

// ---------------------------------------------------------------- project groups (BACKLOG 21)
async function groupCall(run: () => Promise<unknown>): Promise<boolean> {
  if (!requireOnline()) return false;
  try {
    await run();
    return true;
  } catch (e) {
    toast(errText(e), 'error');
    return false;
  }
}

/** «Новая группа…»; with a project path, the project goes into the new group at once */
export function newGroup(path?: string): void {
  useUi.getState().set({
    dialog: {
      kind: 'prompt',
      title: t.groups.newTitle,
      hint: t.groups.hint,
      value: '',
      placeholder: t.groups.namePh,
      confirm: t.groups.create,
      onSubmit: (v) => {
        const name = v.trim();
        if (name) void groupCall(() => agent('group_create', path ? { name, path } : { name }));
      },
    },
  });
}

export function renameGroup(g: ProjectGroup): void {
  useUi.getState().set({
    dialog: {
      kind: 'prompt',
      title: t.groups.renameTitle,
      value: g.name,
      confirm: t.actions.save,
      onSubmit: (v) => {
        const name = v.trim();
        if (name && name !== g.name) void groupCall(() => agent('group_edit', { id: g.id, name }));
      },
    },
  });
}

export function deleteGroup(g: ProjectGroup): void {
  useUi.getState().set({
    dialog: {
      kind: 'confirm',
      title: t.groups.deleteTitle(g.name),
      body: t.groups.deleteBody,
      confirm: t.groups.deleteConfirm,
      onConfirm: () => void groupCall(() => agent('group_delete', { id: g.id })),
    },
  });
}

export function setProjectGroup(path: string, group: string | null): void {
  const p = useData.getState().projects.find((x) => x.path === path);
  if ((p?.group ?? null) === group) return;
  void groupCall(() => agent('project_group', { path, group }));
}

/** collapse / expand: shown at once, the agent keeps it for every app on the VM */
export function toggleGroup(g: ProjectGroup): void {
  const collapsed = !g.collapsed;
  useData.setState((d) => ({ groups: d.groups.map((x) => (x.id === g.id ? { ...x, collapsed } : x)) }));
  void groupCall(() => agent('group_edit', { id: g.id, collapsed }));
}

export function cloneRepo(url: string, dest: string): void {
  openTemp('clone', dest, { url, dest });
}

// ---------------------------------------------------------------- context
/** Folder of the active tab (for Ctrl+Shift+N/S/G); null if no tab. */
export function activeCwd(): string | null {
  const tab = activeTab();
  if (!tab) return null;
  if (tab.kind === 'tmux' && tab.session) {
    const d = useData.getState();
    const s = d.sessions.find((x) => x.name === tab.session);
    const c = s?.claude[0];
    const chat = c ? d.chats[c.chatId] : undefined;
    return chat?.project ?? s?.path ?? tab.cwd;
  }
  return tab.cwd;
}

export function newChatHere(): void {
  const cwd = activeCwd();
  if (cwd) void newChat(cwd);
  else useUi.getState().set({ dialog: { kind: 'newChat' } });
}

export function homeDir(): string {
  return useData.getState().hello?.home ?? '~';
}

export async function resync(): Promise<void> {
  if (!requireOnline()) return;
  try {
    await agent('resync');
  } catch (e) {
    toast(errText(e), 'error');
  }
}

export function copyText(text: string): void {
  void invoke('clipboard.write', { text }).then(() => toast(t.toasts.copied, 'success', undefined, 1500));
}

export function sessionByName(name: string): Session | undefined {
  return useData.getState().sessions.find((s) => s.name === name);
}

/** Show a chat in the sidebar «Чаты» list (filters cleared so the row is visible) and select it. */
export function showChatInList(chatId: string): void {
  const ui = useUi.getState();
  const chat = useData.getState().chats[chatId];
  ui.setLayout({ sidebarOpen: true, sidebarTab: chat?.archived ? 'archive' : 'chats' });
  ui.set({ filter: '', projectFilter: null });
  ui.setSelection({ kind: 'chat', id: chatId });
}
