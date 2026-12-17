import { useVirtualizer } from '@tanstack/react-virtual';
import {
  ChevronDown,
  ChevronRight,
  LoaderCircle,
  MessageCircleQuestion,
  MoreHorizontal,
  Plus,
  Search,
  X,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { DragEvent as ReactDragEvent, KeyboardEvent as ReactKeyboardEvent, ReactNode } from 'react';
import type { Chat, Project, ProjectGroup, Session } from '@shared/model';
import * as A from '../../actions';
import { t } from '../../i18n/ru';
import { sessionAccount } from '../../lib/accounts';
import { AccountBadge } from '../ui/AccountBadge';
import { dayGroup, formatAgo, matches, shortPath } from '../../lib/format';
import type { DayGroup } from '../../lib/format';
import { claudeUi, isUnknownStatus, sessionStatus, sortSessions } from '../../lib/status';
import { useConn } from '../../stores/conn';
import { useData } from '../../stores/data';
import { useTabs } from '../../stores/tabs';
import { useUi } from '../../stores/ui';
import { chatMenu, groupMenu, projectMenu, sessionMenu } from '../menus';
import { groupProjects } from '../../lib/projectGroups';
import { Button } from '../ui/Button';
import { ContextMenu, DropdownMenu } from '../ui/Menu';
import { StatusIcon } from '../ui/StatusIcon';
import { countUi } from '../../lib/uiStats';

const sel = () => useUi.getState();

function Row({
  selected,
  marker,
  onSelect,
  onOpen,
  menu,
  height,
  children,
  title,
  testid,
  dragPath,
  ui,
  uiOpen,
}: {
  /** usage stats ids (BACKLOG 26): a click on the row, and opening it (double click, Enter) */
  ui: string;
  uiOpen: string;
  selected: boolean;
  /** ◆ «you are here» (DESIGN §5.7): filled = the session of the current tab, outline = open in another tab */
  marker?: 'current' | 'open' | null;
  onSelect: () => void;
  onOpen: () => void;
  menu: Parameters<typeof ContextMenu>[0]['items'];
  height: number;
  children: ReactNode;
  title?: string;
  testid?: string;
  /** a project row: dragged onto a group to put the project there (BACKLOG 21) */
  dragPath?: string;
}) {
  const onKey = (e: ReactKeyboardEvent) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      countUi(uiOpen, 'click');
      onOpen();
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const all = Array.from(document.querySelectorAll<HTMLElement>('[data-row]'));
      const i = all.indexOf(e.currentTarget as HTMLElement);
      all[i + (e.key === 'ArrowDown' ? 1 : -1)]?.focus();
    }
  };
  return (
    <ContextMenu items={menu}>
      <div
        data-ui={ui}
        data-row
        data-testid={testid}
        tabIndex={0}
        title={title}
        onClick={onSelect}
        onFocus={onSelect}
        onDoubleClick={() => {
          countUi(uiOpen, 'click');
          onOpen();
        }}
        onKeyDown={onKey}
        draggable={dragPath ? true : undefined}
        onDragStart={
          dragPath
            ? (e) => {
                e.dataTransfer.setData(DRAG_PROJECT, dragPath);
                e.dataTransfer.effectAllowed = 'move';
              }
            : undefined
        }
        className={`group relative flex items-center gap-2 rounded-[4px] px-2 ${selected ? 'bg-selected text-fg' : 'hover:bg-hover has-[[data-state=open]]:bg-hover'}`}
        style={{ height }}
      >
        {marker && (
          <span
            className={`absolute left-[-9px] top-1/2 h-[7px] w-[7px] -translate-y-1/2 rotate-45 rounded-[1px] ${marker === 'current' ? 'bg-accent' : 'border border-control'}`}
            title={marker === 'current' ? t.sidebar.current : undefined}
            aria-hidden
          />
        )}
        {children}
        <DropdownMenu
          items={typeof menu === 'function' ? menu() : menu}
          align="end"
          trigger={
            <button
              data-ui="sidebar.rowMenu"
              aria-label={t.sidebar.rowActions}
              title={t.sidebar.rowActions}
              className="hidden shrink-0 rounded-[4px] p-0.5 text-muted hover:bg-selected hover:text-fg group-hover:block group-focus-within:block data-[state=open]:block data-[state=open]:bg-selected"
              onClick={(e) => e.stopPropagation()}
            >
              <MoreHorizontal size={14} aria-hidden />
            </button>
          }
        />
      </div>
    </ContextMenu>
  );
}

function useRowHeights() {
  const density = useUi((u) => u.settings?.appearance.density ?? 'compact');
  const add = density === 'normal' ? 4 : 0;
  return { row: 28 + add, chat: 40 + add, nested: 24 + add };
}

// ---------------------------------------------------------------- Активные
function ActiveSection() {
  const sessions = useData((d) => d.sessions);
  const tabs = useTabs((s) => s.tabs);
  const activeId = useTabs((s) => s.activeId);
  const selection = useUi((u) => u.selection);
  const expanded = useUi((u) => u.activeExpanded);
  const collapsed = useUi((u) => u.activeCollapsed);
  const online = useConn((c) => c.state.kind === 'online');
  const H = useRowHeights();
  const sorted = sortSessions(sessions);
  const activeTabSession = tabs.find((x) => x.id === activeId)?.session;
  const openSessions = new Set(tabs.filter((x) => x.kind === 'tmux').map((x) => x.session));
  const shown = expanded ? sorted : sorted.slice(0, 5);
  const waiting = sorted.filter((s) => sessionStatus(s).ui === 'waiting').length;
  return (
    <section className={`shrink-0 border-b border-line px-1.5 pb-2 pt-1`} data-section="active">
      <button
        data-ui="sidebar.active.collapse"
        className="flex h-7 w-full items-center gap-1.5 rounded-[4px] px-1.5 hover:bg-hover"
        onClick={() => sel().set({ activeCollapsed: !collapsed })}
        aria-expanded={!collapsed}
      >
        {collapsed ? (
          <ChevronRight size={12} className="text-muted" aria-hidden />
        ) : (
          <ChevronDown size={12} className="text-muted" aria-hidden />
        )}
        <span className="section-title flex-1 text-left">{t.sidebar.active}</span>
        {waiting > 0 && (
          <span className="tnum inline-flex h-[18px] items-center gap-1 rounded-full bg-st-waiting-soft px-2 text-[11px] font-semibold text-st-waiting">
            <MessageCircleQuestion size={11} strokeWidth={2.2} aria-hidden />
            {t.sidebar.waitingBadge(waiting)}
          </span>
        )}
        <span className="tnum min-w-4 text-right text-[12px] text-muted">{sessions.length}</span>
      </button>
      {!collapsed && (
        <div className="pl-2.5">
          {sorted.length === 0 && (
            <div className="flex items-center justify-between gap-2 px-2 py-1 text-[12px] text-muted">
              {t.sidebar.noSessions}
              <Button
                data-ui="sidebar.active.newChat"
                small
                onClick={() => sel().set({ dialog: { kind: 'newChat' } })}
                disabled={!online}
              >
                <Plus size={13} aria-hidden />
                {t.actions.newChat}
              </Button>
            </div>
          )}
          {shown.map((s) => (
            <SessionRow
              key={s.name}
              s={s}
              height={H.row}
              selected={selection?.kind === 'session' && selection.name === s.name}
              open={openSessions.has(s.name)}
              current={activeTabSession === s.name}
            />
          ))}
          {sorted.length > 5 && (
            <button
              data-ui="sidebar.active.more"
              className="h-6 rounded-[4px] px-2 text-[12px] text-muted hover:bg-hover hover:text-fg"
              onClick={() => sel().set({ activeExpanded: !expanded })}
            >
              {expanded ? t.sidebar.less : t.sidebar.more(sorted.length - 5)}
            </button>
          )}
        </div>
      )}
    </section>
  );
}

function SessionRow({
  s,
  height,
  selected,
  open,
  current,
}: {
  s: Session;
  height: number;
  selected: boolean;
  open: boolean;
  current: boolean;
}) {
  const st = sessionStatus(s);
  const word = s.claude.length
    ? isUnknownStatus(st.raw)
      ? (st.raw ?? '')
      : t.status[st.ui]
    : s.command || '?';
  // a session started on a second Claude Code account says so (BACKLOG 23)
  const accounts = useData((d) => d.accounts);
  const acc = sessionAccount(accounts, s);
  const tip = [
    shortPath(s.path, useData.getState().hello?.home ?? null),
    acc && t.accounts.sessionAccount(acc.name),
    t.sidebar.clients(s.attached),
    t.sidebar.activity(formatAgo(s.activity)),
  ]
    .filter(Boolean)
    .join('\n');
  return (
    <Row
      ui="sidebar.session"
      uiOpen="sidebar.session.open"
      testid={`session-${s.name}`}
      selected={selected}
      marker={current ? 'current' : open ? 'open' : null}
      height={height}
      title={tip}
      onSelect={() => sel().setSelection({ kind: 'session', name: s.name })}
      onOpen={() => A.openSession(s.name)}
      menu={() => sessionMenu(s)}
    >
      <StatusIcon status={st.ui} unknown={isUnknownStatus(st.raw)} />
      <span className={`min-w-0 flex-1 truncate ${current ? 'font-medium' : ''}`}>{s.name}</span>
      {s.windows > 1 && (
        <span className="tnum text-[11px] text-faint">{t.sidebar.windows(s.windows - 1)}</span>
      )}
      {acc && <AccountBadge a={acc} label={t.accounts.sessionAccount(acc.name)} />}
      <span
        className={`shrink-0 text-[12px] group-hover:hidden ${st.ui === 'waiting' ? 'font-medium text-st-waiting' : st.ui === 'busy' ? 'text-st-busy' : 'text-muted'} ${s.claude.length ? '' : 'mono'}`}
      >
        {word}
      </span>
    </Row>
  );
}

// ---------------------------------------------------------------- Проекты
const DRAG_PROJECT = 'application/x-claudespace-project';

/** a place a project row can be dropped on: a group, or «Без группы» */
function useProjectDrop(onDrop: (path: string) => void) {
  const [over, setOver] = useState(false);
  const props = {
    onDragOver: (e: ReactDragEvent) => {
      if (!e.dataTransfer.types.includes(DRAG_PROJECT)) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'move';
      setOver(true);
    },
    onDragLeave: (e: ReactDragEvent) => {
      if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver(false);
    },
    onDrop: (e: ReactDragEvent) => {
      setOver(false);
      const path = e.dataTransfer.getData(DRAG_PROJECT);
      if (!path) return;
      e.preventDefault();
      onDrop(path);
    },
  };
  return { over, props };
}

const DROP_OVER = 'bg-hover shadow-[inset_0_0_0_1px_var(--accent)]';

function ProjectList({ filter }: { filter: string }) {
  const projects = useData((d) => d.projects);
  const groups = useData((d) => d.groups);
  const chats = useData((d) => d.chats);
  const byProject = useMemo(() => {
    const m = new Map<string, Chat[]>();
    for (const c of Object.values(chats)) {
      if (c.archived || !c.project) continue;
      const l = m.get(c.project) ?? [];
      l.push(c);
      m.set(c.project, l);
    }
    for (const l of m.values()) l.sort((a, b) => b.lastAt - a.lastAt);
    return m;
  }, [chats]);
  const { sections, rest } = useMemo(
    () => groupProjects(projects, groups, filter),
    [projects, groups, filter],
  );
  if (!sections.length && !rest.length)
    return <Empty text={filter ? t.sidebar.notFound(filter) : t.sidebar.noProjects} />;
  const item = (p: Project) => <ProjectItem key={p.path} p={p} chats={byProject.get(p.path) ?? []} />;
  return (
    <div className="px-1.5 py-1" data-list="projects">
      {sections.map((s) => (
        <GroupBlock key={s.group.id} group={s.group} count={s.projects.length} open={s.open}>
          {s.projects.length ? (
            s.projects.map(item)
          ) : (
            <div className="px-2 py-1 text-[12px] leading-snug text-faint">{t.groups.empty}</div>
          )}
        </GroupBlock>
      ))}
      {sections.length > 0 && (rest.length > 0 || !filter) ? (
        <RestBlock>{rest.map(item)}</RestBlock>
      ) : (
        rest.map(item)
      )}
    </div>
  );
}

function GroupBlock({
  group,
  count,
  open,
  children,
}: {
  group: ProjectGroup;
  count: number;
  open: boolean;
  children: ReactNode;
}) {
  const drop = useProjectDrop((path) => A.setProjectGroup(path, group.id));
  const H = useRowHeights();
  return (
    <div
      {...drop.props}
      className={`rounded-[4px] ${drop.over ? DROP_OVER : ''}`}
      data-testid={`group-${group.name}`}
    >
      <ContextMenu items={() => groupMenu(group)}>
        <div
          className="group flex items-center gap-1 rounded-[4px] pr-2 hover:bg-hover"
          style={{ height: H.row }}
        >
          <button
            data-ui="sidebar.group.toggle"
            className="flex h-full min-w-0 flex-1 items-center gap-1.5 rounded-[4px] pl-1.5 text-left"
            aria-expanded={open}
            onClick={() => A.toggleGroup(group)}
          >
            {open ? (
              <ChevronDown size={12} className="shrink-0 text-muted" aria-hidden />
            ) : (
              <ChevronRight size={12} className="shrink-0 text-muted" aria-hidden />
            )}
            <span className="min-w-0 truncate font-medium">{group.name}</span>
            <span className="tnum shrink-0 text-[12px] text-muted" aria-label={t.groups.count(count)}>
              {count}
            </span>
          </button>
          <DropdownMenu
            items={groupMenu(group)}
            align="end"
            trigger={
              <button
                data-ui="sidebar.group.menu"
                aria-label={t.groups.actions(group.name)}
                title={t.groups.actions(group.name)}
                className="hidden shrink-0 rounded-[4px] p-0.5 text-muted hover:bg-selected hover:text-fg group-hover:block group-focus-within:block data-[state=open]:block data-[state=open]:bg-selected"
              >
                <MoreHorizontal size={14} aria-hidden />
              </button>
            }
          />
        </div>
      </ContextMenu>
      {open && <div className="pl-3">{children}</div>}
    </div>
  );
}

/** projects without a group, under a label that is also where a project is dropped to leave its group */
function RestBlock({ children }: { children: ReactNode }) {
  const drop = useProjectDrop((path) => A.setProjectGroup(path, null));
  return (
    <div
      {...drop.props}
      className={`mt-1 rounded-[4px] ${drop.over ? DROP_OVER : ''}`}
      data-testid="group-rest"
    >
      <div className="px-2 pb-0.5 pt-1.5 text-[12px] text-faint">{t.groups.rest}</div>
      {children}
    </div>
  );
}

function ProjectItem({ p, chats: pc }: { p: Project; chats: Chat[] }) {
  const home = useData((d) => d.hello?.home ?? null);
  const selected = useUi((u) => u.selection?.kind === 'project' && u.selection.path === p.path);
  const selection = useUi((u) => u.selection);
  const open = useUi((u) => !!u.expanded[p.path]);
  const H = useRowHeights();
  return (
    <div>
      <Row
        ui="sidebar.project"
        uiOpen="sidebar.project.open"
        testid={`project-${p.name}`}
        selected={selected}
        height={H.row}
        title={shortPath(p.path, home)}
        onSelect={() => sel().setSelection({ kind: 'project', path: p.path })}
        onOpen={() => A.projectMain(p)}
        menu={() => projectMenu(p)}
        dragPath={p.path}
      >
        <button
          data-ui="sidebar.project.expand"
          aria-label={open ? t.sidebar.collapse : t.sidebar.expand}
          aria-expanded={open}
          className="-ml-1 rounded-[4px] p-0.5 text-muted hover:bg-selected hover:text-fg"
          onClick={(e) => {
            e.stopPropagation();
            sel().set({ expanded: { ...sel().expanded, [p.path]: !open } });
          }}
        >
          {open ? <ChevronDown size={12} aria-hidden /> : <ChevronRight size={12} aria-hidden />}
        </button>
        {p.liveSession ? <StatusIcon status={claudeUi(p.liveStatus)} size={12} /> : <span className="w-3" />}
        <span className="min-w-0 truncate">{p.name}</span>
        {p.git && <span className="mono min-w-0 shrink truncate text-[11px] text-git">{p.git.branch}</span>}
        {p.git?.dirty && (
          <span className="text-dirty" title={t.sidebar.dirty} aria-label={t.sidebar.dirty}>
            ✱
          </span>
        )}
        <span className="flex-1" />
        <span className="tnum shrink-0 text-[12px] text-muted group-hover:hidden">{formatAgo(p.lastAt)}</span>
      </Row>
      {open && (
        <div className="pl-6">
          {pc.slice(0, 10).map((c) => (
            <NestedChat
              key={c.id}
              c={c}
              height={H.nested}
              selected={selection?.kind === 'chat' && selection.id === c.id}
            />
          ))}
          {pc.length === 0 && (
            <div className="px-2 py-0.5 text-[12px] text-faint">{t.sidebar.noProjectChats}</div>
          )}
          {pc.length > 10 && (
            <button
              data-ui="sidebar.project.allChats"
              className="h-6 rounded-[4px] px-2 text-[12px] text-muted hover:bg-hover hover:text-fg"
              onClick={() => {
                sel().setLayout({ sidebarTab: 'chats' });
                sel().set({ projectFilter: p.path });
              }}
            >
              {t.sidebar.allProjectChats(pc.length)}
            </button>
          )}
        </div>
      )}
    </div>
  );
}

function NestedChat({ c, height, selected }: { c: Chat; height: number; selected: boolean }) {
  return (
    <Row
      ui="sidebar.nestedChat"
      uiOpen="sidebar.nestedChat.open"
      testid={`chat-${c.id}`}
      selected={selected}
      height={height}
      onSelect={() => sel().setSelection({ kind: 'chat', id: c.id })}
      onOpen={() => void A.continueChat(c)}
      menu={() => chatMenu(c)}
    >
      {c.open ? <StatusIcon status={claudeUi(c.open.status)} size={12} /> : <span className="w-3" />}
      <span className="min-w-0 flex-1 truncate text-[13px]">{c.title}</span>
      <span className="tnum shrink-0 text-[12px] text-muted group-hover:hidden">{formatAgo(c.lastAt)}</span>
    </Row>
  );
}

// ---------------------------------------------------------------- Чаты / Архив
type ListItem = { kind: 'head'; group: DayGroup } | { kind: 'chat'; chat: Chat };
const GROUP_LABEL: Record<DayGroup, string> = {
  today: t.sidebar.today,
  yesterday: t.sidebar.yesterday,
  week: t.sidebar.week,
  earlier: t.sidebar.earlier,
};

export function buildChatItems(chats: Chat[], now = Date.now()): ListItem[] {
  const out: ListItem[] = [];
  let last: DayGroup | null = null;
  for (const c of chats) {
    const g = dayGroup(c.lastAt, now);
    if (g !== last) {
      out.push({ kind: 'head', group: g });
      last = g;
    }
    out.push({ kind: 'chat', chat: c });
  }
  return out;
}

function ChatList({ archived, filter }: { archived: boolean; filter: string }) {
  const chats = useData((d) => d.chats);
  const projects = useData((d) => d.projects);
  const home = useData((d) => d.hello?.home ?? null);
  const projectFilter = useUi((u) => u.projectFilter);
  const selection = useUi((u) => u.selection);
  const H = useRowHeights();
  const nameOf = useMemo(() => new Map(projects.map((p) => [p.path, p.name])), [projects]);
  const list = useMemo(
    () =>
      Object.values(chats)
        .filter((c) => c.archived === archived)
        .filter((c) => !projectFilter || c.project === projectFilter)
        .filter((c) =>
          matches(filter, c.title, c.project ? (nameOf.get(c.project) ?? c.project) : null, c.firstPrompt),
        )
        .sort((a, b) => b.lastAt - a.lastAt),
    [chats, archived, filter, projectFilter, nameOf],
  );
  const items = useMemo(() => buildChatItems(list), [list]);
  const parent = useRef<HTMLDivElement>(null);
  const v = useVirtualizer({
    count: items.length,
    getScrollElement: () => parent.current,
    estimateSize: (i) => (items[i]?.kind === 'head' ? 20 : H.chat),
    overscan: 12,
  });
  // a chat selected from elsewhere (e.g. «в списке чатов» in the right panel) is scrolled into view
  const selectedChat = selection?.kind === 'chat' ? selection.id : null;
  useEffect(() => {
    if (!selectedChat) return;
    const i = items.findIndex((it) => it.kind === 'chat' && it.chat.id === selectedChat);
    if (i >= 0) v.scrollToIndex(i, { align: 'auto' });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedChat]);
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {projectFilter && (
        <div className="mx-2 mt-1.5 flex h-6 items-center gap-1 rounded-[4px] bg-accent-soft pl-2 pr-1 text-[12px]">
          <span className="min-w-0 flex-1 truncate">
            {nameOf.get(projectFilter) ?? shortPath(projectFilter, home)}
          </span>
          <button
            data-ui="sidebar.chats.clearProject"
            aria-label={t.sidebar.clearProject}
            title={t.sidebar.clearProject}
            className="rounded-[4px] p-0.5 hover:bg-hover"
            onClick={() => sel().set({ projectFilter: null })}
          >
            <X size={12} aria-hidden />
          </button>
        </div>
      )}
      {!items.length ? (
        <>
          <Empty
            text={filter ? t.sidebar.notFound(filter) : archived ? t.sidebar.archiveEmpty : t.sidebar.noChats}
          />
          {filter.trim().length >= 2 && <SearchInText filter={filter} />}
        </>
      ) : (
        <div
          ref={parent}
          className="min-h-0 flex-1 overflow-y-auto px-1.5"
          data-list={archived ? 'archive' : 'chats'}
        >
          <div style={{ height: v.getTotalSize(), position: 'relative' }}>
            {v.getVirtualItems().map((vi) => {
              const it = items[vi.index] as ListItem;
              return (
                <div
                  key={vi.key}
                  style={{
                    position: 'absolute',
                    top: 0,
                    left: 0,
                    right: 0,
                    transform: `translateY(${vi.start}px)`,
                  }}
                >
                  {it.kind === 'head' ? (
                    <div className="sticky top-0 flex h-5 items-end bg-surface px-2 text-[12px] font-semibold text-muted">
                      {GROUP_LABEL[it.group]}
                    </div>
                  ) : (
                    <ChatRow
                      c={it.chat}
                      height={H.chat}
                      selected={selection?.kind === 'chat' && selection.id === it.chat.id}
                      projectName={
                        it.chat.project
                          ? (nameOf.get(it.chat.project) ?? shortPath(it.chat.project, home))
                          : t.sidebar.noFolder
                      }
                    />
                  )}
                </div>
              );
            })}
          </div>
          <SearchInText filter={filter} />
        </div>
      )}
    </div>
  );
}

function ChatRow({
  c,
  height,
  selected,
  projectName,
}: {
  c: Chat;
  height: number;
  selected: boolean;
  projectName: string;
}) {
  return (
    <Row
      ui="sidebar.chat"
      uiOpen="sidebar.chat.open"
      testid={`chat-${c.id}`}
      selected={selected}
      height={height}
      title={c.firstPrompt ?? undefined}
      onSelect={() => sel().setSelection({ kind: 'chat', id: c.id })}
      onOpen={() => void A.continueChat(c)}
      menu={() => chatMenu(c)}
    >
      <div className="flex min-w-0 flex-1 flex-col justify-center">
        <div className="flex min-w-0 items-center gap-1.5">
          {c.open && <StatusIcon status={claudeUi(c.open.status)} size={12} />}
          <span className={`min-w-0 truncate ${selected ? 'font-medium' : ''}`}>{c.title}</span>
        </div>
        <div className="tnum truncate text-[12px] text-muted">
          {projectName} · {formatAgo(c.lastAt)} · {t.sidebar.prompts(c.prompts, c.promptsApprox)}
        </div>
      </div>
    </Row>
  );
}

/** «Искать в тексте чатов…»: opens the full-text search (agent, stage 6) with the filter as the query */
function SearchInText({ filter }: { filter: string }) {
  const q = filter.trim();
  return (
    <button
      data-ui="sidebar.searchInText"
      type="button"
      data-testid="search-in-text"
      className="flex w-full items-center gap-1.5 truncate rounded-[4px] px-2 py-2 text-left text-[12px] text-faint hover:bg-hover hover:text-fg"
      onClick={() => sel().set({ chatSearch: q })}
    >
      <Search size={12} className="shrink-0" aria-hidden />
      <span className="truncate">{q.length >= 2 ? t.sidebar.searchInTextQ(q) : t.sidebar.searchInText}</span>
    </button>
  );
}

function Empty({ text }: { text: string }) {
  return <div className="px-4 py-6 text-center text-[12px] leading-relaxed text-muted">{text}</div>;
}

// ---------------------------------------------------------------- Sidebar
export function Sidebar() {
  const tab = useUi((u) => u.layout.sidebarTab);
  const filter = useUi((u) => u.filter);
  const stale = useData((d) => d.stale);
  const online = useConn((c) => c.state.kind === 'online');
  const [focusFilter] = useState(0);
  const tabs: { id: 'projects' | 'chats' | 'archive'; label: string }[] = [
    { id: 'projects', label: t.sidebar.projects },
    { id: 'chats', label: t.sidebar.chats },
    { id: 'archive', label: t.sidebar.archive },
  ];
  return (
    <aside
      data-sidebar
      data-ui-area="sidebar"
      className="flex h-full min-h-0 flex-col bg-surface"
      key={focusFilter}
    >
      <ActiveSection />
      <div className="shrink-0 px-2 pt-2">
        <div className="flex rounded-[6px] border border-line bg-base p-0.5" role="tablist">
          {tabs.map((x) => (
            <button
              data-ui="sidebar.tab"
              key={x.id}
              role="tab"
              aria-selected={tab === x.id}
              data-sidebar-focus={x.id === tab ? '' : undefined}
              className={`h-6 flex-1 rounded-[4px] text-[12px] transition-colors duration-100 ${tab === x.id ? 'bg-selected font-semibold text-fg' : 'text-muted hover:bg-hover hover:text-fg'}`}
              onClick={() => {
                sel().setLayout({ sidebarTab: x.id });
                sel().set({ projectFilter: null });
              }}
            >
              {x.label}
            </button>
          ))}
        </div>
        <div className="mt-1.5 flex items-center gap-1">
          <div className="flex h-7 flex-1 items-center gap-1.5 rounded-[4px] border border-control bg-base px-2 focus-within:border-accent focus-within:outline focus-within:outline-1 focus-within:outline-accent">
            <Search size={13} className="text-faint" aria-hidden />
            <input
              data-filter
              value={filter}
              onChange={(e) => sel().set({ filter: e.target.value })}
              onKeyDown={(e) => {
                if (e.key === 'Escape') sel().set({ filter: '' });
                if (e.key === 'ArrowDown')
                  document.querySelector<HTMLElement>('[data-list] [data-row]')?.focus();
              }}
              placeholder={t.sidebar.filter}
              aria-label={t.sidebar.filter}
              className="min-w-0 flex-1 bg-transparent text-[13px] outline-none"
            />
            {filter && (
              <button
                data-ui="sidebar.clearFilter"
                aria-label={t.sidebar.clearFilter}
                title={t.sidebar.clearFilter}
                className="rounded-[4px] p-0.5 text-muted hover:bg-hover hover:text-fg"
                onClick={() => sel().set({ filter: '' })}
              >
                <X size={12} aria-hidden />
              </button>
            )}
          </div>
          <DropdownMenu
            align="end"
            trigger={
              <button
                data-ui="sidebar.create"
                aria-label={t.sidebar.create}
                title={t.sidebar.create}
                className="flex h-7 w-7 items-center justify-center rounded-[6px] text-muted hover:bg-hover hover:text-fg active:bg-selected disabled:opacity-45"
                disabled={!online}
              >
                <Plus size={15} aria-hidden />
              </button>
            }
            items={[
              {
                uiId: 'menu.create.project',
                label: t.actions.createProject,
                run: () => sel().set({ dialog: { kind: 'createProject' } }),
              },
              {
                uiId: 'menu.create.clone',
                label: t.actions.clone,
                run: () => sel().set({ dialog: { kind: 'clone' } }),
              },
              { uiId: 'menu.create.group', label: t.groups.newGroup, run: () => A.newGroup() },
            ]}
          />
        </div>
        {stale && (
          <div className="flex items-center gap-1.5 px-1 pt-1.5 text-[12px] text-faint" role="status">
            <LoaderCircle size={11} className="anim-spin" aria-hidden />
            {t.sidebar.stale}
          </div>
        )}
      </div>
      <div className={`flex min-h-0 flex-1 flex-col ${tab === 'projects' ? 'overflow-y-auto' : ''}`}>
        {tab === 'projects' && <ProjectList filter={filter} />}
        {tab === 'chats' && <ChatList archived={false} filter={filter} />}
        {tab === 'archive' && <ChatList archived filter={filter} />}
      </div>
    </aside>
  );
}
