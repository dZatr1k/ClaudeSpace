// What a tab is called and what state it is in: shared by the tab strip and the pane headers of split view.
import type { AccountList, Chat, Session, Tab, UiStatus } from '@shared/model';
import { useConn } from '../stores/conn';
import { useData } from '../stores/data';
import { sessionAccount } from './accounts';
import type { BadgeAccount } from './accounts';
import { sessionStatus } from './status';

export interface TabInfo {
  /** the project folder name when Claude runs in the tab, else the tab's own title */
  title: string;
  chatTitle: string | null;
  path: string | null;
  status: UiStatus;
  /** the Claude Code account of the tab's session, when there are several (BACKLOG 23) */
  account: BadgeAccount | null;
}

export interface TabData {
  sessions: Session[];
  chats: Record<string, Chat>;
  accounts: AccountList | null;
  online: boolean;
}

function tabStatus(tab: Tab, session: Session | undefined, online: boolean): UiStatus {
  if (!online || tab.term === 'offline') return 'offline';
  if (tab.term === 'ended' || tab.term === 'error') return 'error';
  if (tab.kind !== 'tmux' || !session) return 'none';
  return sessionStatus(session).ui;
}

export function describeTab(tab: Tab, d: TabData): TabInfo {
  const s = tab.session ? d.sessions.find((x) => x.name === tab.session) : undefined;
  const chat = s?.claude[0] ? d.chats[s.claude[0].chatId] : tab.chatId ? d.chats[tab.chatId] : undefined;
  return {
    title: chat?.project ? chat.project.split('/').pop() || tab.title : tab.title,
    chatTitle: chat?.title ?? null,
    path: s?.path ?? tab.cwd ?? null,
    status: tabStatus(tab, s, d.online),
    // an ended tab's session is gone: a new session of the same name is not its account
    account:
      tab.kind === 'tmux' && !['ended', 'error', 'exited'].includes(tab.term)
        ? sessionAccount(d.accounts, s)
        : null,
  };
}

/** Several chats of one project have the same name on their tabs. Each of those gets a detail that tells it apart:
 * the chat's title, or the session name while there is no title (or two tabs share it). null: the name is enough. */
export function tabDetails(
  tabs: { title: string; chatTitle: string | null; session: string | null }[],
): (string | null)[] {
  return tabs.map((x) => {
    const same = tabs.filter((y) => y.title === x.title);
    if (same.length < 2) return null;
    const ownTitle = x.chatTitle && same.filter((y) => y.chatTitle === x.chatTitle).length === 1;
    const detail = ownTitle ? x.chatTitle : x.session;
    return detail === x.title ? null : detail;
  });
}

export function useTabData(): TabData {
  const sessions = useData((d) => d.sessions);
  const chats = useData((d) => d.chats);
  const accounts = useData((d) => d.accounts);
  const online = useConn((c) => c.state.kind === 'online');
  return { sessions, chats, accounts, online };
}

export function useTabInfo(tab: Tab): TabInfo {
  return describeTab(tab, useTabData());
}
