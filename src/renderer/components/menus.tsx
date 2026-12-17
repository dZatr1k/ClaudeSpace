// Context menu entries per entity (DESIGN §2 parity table).
import {
  Archive,
  ArchiveRestore,
  Code,
  Copy,
  Folder,
  FolderPen,
  GitBranch,
  Group,
  MessageSquare,
  Pencil,
  Plus,
  SquareTerminal,
  Trash2,
  Ungroup,
  X,
} from 'lucide-react';
import type { Chat, Project, ProjectGroup, Session, Tab } from '@shared/model';
import * as A from '../actions';
import { t } from '../i18n/ru';
import { useUi } from '../stores/ui';
import type { MenuEntry } from './ui/Menu';
import { AccountBadge } from './ui/AccountBadge';
import { several } from '../lib/accounts';
import { useData } from '../stores/data';

/** «Новый чат на …» per signed-in account, the current one first (BACKLOG 23); none with one account */
function chatAccounts() {
  const list = useData.getState().accounts;
  if (!list || !several(list)) return [];
  const ok = list.accounts.filter((a) => a.loggedIn || a.id === list.current);
  return [...ok.filter((a) => a.id === list.current), ...ok.filter((a) => a.id !== list.current)];
}

const I = 14;

export function chatMenu(c: Chat): MenuEntry[] {
  if (c.archived)
    return [
      {
        uiId: 'menu.archivedChat.restore',
        label: t.actions.restore,
        icon: <ArchiveRestore size={I} />,
        run: () => void A.restoreChat(c),
      },
      {
        uiId: 'menu.archivedChat.copyId',
        label: t.actions.copyId,
        icon: <Copy size={I} />,
        run: () => A.copyText(c.id),
      },
    ];
  return [
    {
      uiId: 'menu.chat.continue',
      label: c.open ? t.actions.goTo : t.actions.continue,
      icon: <MessageSquare size={I} />,
      run: () => void A.continueChat(c),
    },
    'sep',
    {
      uiId: 'menu.chat.archive',
      label: t.actions.archive,
      icon: <Archive size={I} />,
      disabled: !!c.open,
      run: () => void A.archiveChat(c),
    },
    {
      uiId: 'menu.chat.rename',
      label: t.actions.rename,
      icon: <Pencil size={I} />,
      run: () => A.renameChat(c),
    },
    {
      uiId: 'menu.chat.copyId',
      label: t.actions.copyId,
      icon: <Copy size={I} />,
      run: () => A.copyText(c.id),
    },
    ...(c.project
      ? [
          {
            uiId: 'menu.chat.openProjectFolder',
            label: t.actions.openProjectFolder,
            icon: <Folder size={I} />,
            run: () => {
              useUi.getState().setLayout({ sidebarTab: 'projects' });
              useUi
                .getState()
                .set({ expanded: { ...useUi.getState().expanded, [c.project as string]: true } });
              useUi.getState().setSelection({ kind: 'project', path: c.project as string });
            },
          } as MenuEntry,
        ]
      : []),
  ];
}

export function projectMenu(p: Project): MenuEntry[] {
  return [
    ...(p.liveSession
      ? [
          {
            uiId: 'menu.project.goToSession',
            label: `${t.actions.goTo}: ${p.liveSession}`,
            icon: <MessageSquare size={I} />,
            run: () => A.openSession(p.liveSession as string),
          } as MenuEntry,
        ]
      : []),
    ...(chatAccounts().length
      ? chatAccounts().map((a): MenuEntry => ({
          uiId: 'menu.project.newChatOnAccount',
          label: t.accounts.newChatOn(a.name),
          icon: <AccountBadge a={a} />,
          run: () => void A.newChat(p.path, a.id),
        }))
      : [
          {
            uiId: 'menu.project.newChat',
            label: t.actions.newChat,
            icon: <Plus size={I} />,
            run: () => void A.newChat(p.path),
          },
        ]),
    {
      uiId: 'menu.project.shell',
      label: t.actions.shell,
      icon: <SquareTerminal size={I} />,
      run: () => A.openTemp('shell', p.path),
    },
    {
      uiId: 'menu.project.lazygit',
      label: t.actions.lazygit,
      icon: <GitBranch size={I} />,
      disabled: !p.git,
      run: () => A.openTemp('lazygit', p.path),
    },
    {
      uiId: 'menu.project.yazi',
      label: t.actions.yazi,
      icon: <Folder size={I} />,
      run: () => A.openTemp('yazi', p.path),
    },
    {
      uiId: 'menu.project.vscode',
      label: t.actions.vscode,
      icon: <Code size={I} />,
      run: () => A.openVsCode(p.path),
    },
    ...(p.isHome || p.path.includes('/.claude/worktrees/')
      ? []
      : [
          {
            uiId: 'menu.project.rename',
            label: t.actions.moveProject,
            icon: <FolderPen size={I} />,
            run: () => useUi.getState().set({ dialog: { kind: 'moveProject', path: p.path } }),
          } as MenuEntry,
        ]),
    'sep',
    ...groupEntries(p),
    'sep',
    {
      uiId: 'menu.project.createProject',
      label: t.actions.createProject,
      icon: <Plus size={I} />,
      run: () => useUi.getState().set({ dialog: { kind: 'createProject' } }),
    },
    {
      uiId: 'menu.project.clone',
      label: t.actions.clone,
      icon: <GitBranch size={I} />,
      run: () => useUi.getState().set({ dialog: { kind: 'clone' } }),
    },
  ];
}

/** «В группу «…»» for every other group, «В новую группу…», «Убрать из группы» (BACKLOG 21) */
function groupEntries(p: Project): MenuEntry[] {
  const groups = [...useData.getState().groups].sort((a, b) => a.name.localeCompare(b.name, 'ru'));
  const cur = groups.find((g) => g.id === p.group);
  return [
    ...groups
      .filter((g) => g.id !== cur?.id)
      .map((g): MenuEntry => ({
        uiId: 'menu.project.toGroup',
        label: t.groups.moveTo(g.name),
        icon: <Group size={I} />,
        run: () => A.setProjectGroup(p.path, g.id),
      })),
    {
      uiId: 'menu.project.toNewGroup',
      label: t.groups.toNew,
      icon: <Plus size={I} />,
      run: () => A.newGroup(p.path),
    },
    ...(cur
      ? [
          {
            uiId: 'menu.project.removeFromGroup',
            label: t.groups.removeFrom(cur.name),
            icon: <Ungroup size={I} />,
            run: () => A.setProjectGroup(p.path, null),
          } as MenuEntry,
        ]
      : []),
  ];
}

export function groupMenu(g: ProjectGroup): MenuEntry[] {
  return [
    {
      uiId: 'menu.group.rename',
      label: t.groups.rename,
      icon: <Pencil size={I} />,
      run: () => A.renameGroup(g),
    },
    'sep',
    {
      uiId: 'menu.group.delete',
      label: t.groups.delete,
      icon: <Trash2 size={I} />,
      danger: true,
      run: () => A.deleteGroup(g),
    },
  ];
}

export function sessionMenu(s: Session): MenuEntry[] {
  return [
    {
      uiId: 'menu.session.goTo',
      label: t.actions.goTo,
      icon: <SquareTerminal size={I} />,
      run: () => A.openSession(s.name),
    },
    {
      uiId: 'menu.session.rename',
      label: t.actions.rename,
      icon: <Pencil size={I} />,
      run: () => A.renameSession(s.name),
    },
    {
      uiId: 'menu.session.detachTab',
      label: t.actions.detachTab,
      icon: <X size={I} />,
      run: () => A.detachSessionTab(s.name),
    },
    {
      uiId: 'menu.session.copyName',
      label: t.actions.copyName,
      icon: <Copy size={I} />,
      run: () => A.copyText(s.name),
    },
    'sep',
    {
      uiId: 'menu.session.kill',
      label: t.actions.killSession,
      icon: <Trash2 size={I} />,
      danger: true,
      run: () => A.killSession(s.name),
    },
  ];
}

export function tabMenu(tab: Tab): MenuEntry[] {
  if (tab.kind !== 'tmux' || !tab.session)
    return [
      {
        uiId: 'menu.tab.close',
        label: t.actions.closeTab,
        icon: <X size={I} />,
        run: () => A.closeTab(tab.id),
      },
    ];
  const name = tab.session;
  return [
    {
      uiId: 'menu.tab.rename',
      label: t.actions.rename,
      icon: <Pencil size={I} />,
      run: () => A.renameSession(name),
    },
    {
      uiId: 'menu.tab.detach',
      label: t.actions.detachTab,
      icon: <X size={I} />,
      hint: 'Ctrl+Shift+W',
      run: () => A.closeTab(tab.id),
    },
    {
      uiId: 'menu.tab.copyName',
      label: t.actions.copyName,
      icon: <Copy size={I} />,
      run: () => A.copyText(name),
    },
    'sep',
    {
      uiId: 'menu.tab.kill',
      label: t.actions.killSession,
      icon: <Trash2 size={I} />,
      danger: true,
      run: () => A.killSession(name),
    },
  ];
}
