// Lists from the VM, updated by agent events (never polled by the UI).
import { create } from 'zustand';
import type {
  AccountList,
  Chat,
  DoctorWarning,
  Hello,
  Limits,
  Project,
  ProjectGroup,
  Session,
  Snapshot,
  SystemStats,
  Usage,
} from '@shared/model';
import type { UsageReport, UsageWindow, VmPort } from '@shared/protocol';

export type UsageOk = Extract<UsageReport, { ok: true }>;
export type WindowOk = Extract<UsageWindow, { ok: true }>;

export interface DataState {
  sessions: Session[];
  chats: Record<string, Chat>;
  projects: Project[];
  /** groups of the project list (BACKLOG 21) */
  groups: ProjectGroup[];
  system: SystemStats | null;
  doctor: DoctorWarning | null;
  usage: Usage | null;
  /** the last answers of the «Расход» screen: it opens with them and asks for new ones */
  usageReports: Partial<Record<number, UsageOk>>;
  usageWindow: WindowOk | null;
  /** subscription limits of the current account (agent limits, BACKLOG 24) */
  limits: Limits | null;
  /** limits of every account by id (BACKLOG 23) */
  limitsBy: Record<string, Limits>;
  /** Claude Code accounts on the VM; null until the agent answered once */
  accounts: AccountList | null;
  hello: Hello | null;
  /** lists come from the snapshot cache / last connection, not live */
  stale: boolean;
  staleAt: number | null;
  /** an active_changed arrived since the last (re)connect */
  sessionsSynced: boolean;
  /** listening TCP ports of the user's processes on the VM (BACKLOG 10) */
  ports: VmPort[];
}

interface DataStore extends DataState {
  loadSnapshot(s: Snapshot | null): void;
  apply(event: string, data: unknown): void;
  markStale(): void;
  setUsage(u: Usage): void;
  setUsageReport(r: UsageOk): void;
  setUsageWindow(w: WindowOk): void;
  /** limits of one account; without an id: the current one */
  setLimits(l: Limits, account?: string): void;
  setAccounts(a: AccountList): void;
}

/** the account new chats start with ("main" until the agent says otherwise) */
export function currentAccount(st: Pick<DataState, 'accounts'>): string {
  return st.accounts?.current ?? 'main';
}

export function applyEvent(st: DataState, event: string, data: unknown): Partial<DataState> | null {
  switch (event) {
    case 'hello':
      return { hello: data as Hello };
    case 'active_changed':
      return { sessions: (data as { sessions: Session[] }).sessions, sessionsSynced: true, stale: false };
    case 'chats_changed': {
      const d = data as { full?: Chat[]; upsert?: Chat[]; remove?: string[] };
      const chats = d.full ? Object.fromEntries(d.full.map((c) => [c.id, c])) : { ...st.chats };
      for (const c of d.upsert ?? []) chats[c.id] = c;
      for (const id of d.remove ?? []) delete chats[id];
      return { chats };
    }
    case 'projects_changed': {
      const d = data as { full: Project[]; groups?: ProjectGroup[] };
      return { projects: d.full, groups: d.groups ?? [] };
    }
    case 'system':
      return { system: data as SystemStats };
    case 'doctor_warning':
      return { doctor: data as DoctorWarning };
    case 'ports_changed':
      return { ports: (data as { ports: VmPort[] }).ports ?? [] };
    default:
      return null; // unknown events are ignored (forward compatible)
  }
}

export const useData = create<DataStore>((set) => ({
  sessions: [],
  chats: {},
  projects: [],
  groups: [],
  system: null,
  doctor: null,
  usage: null,
  usageReports: {},
  usageWindow: null,
  limits: null,
  limitsBy: {},
  accounts: null,
  hello: null,
  stale: true,
  staleAt: null,
  sessionsSynced: false,
  ports: [],
  loadSnapshot: (s) => {
    if (!s) return;
    set({
      sessions: s.sessions ?? [],
      chats: Object.fromEntries((s.chats ?? []).map((c) => [c.id, c])),
      projects: s.projects ?? [],
      groups: s.groups ?? [],
      system: s.system,
      doctor: s.doctor,
      usage: s.usage,
      limitsBy: s.limitsBy ?? (s.limits ? { main: s.limits } : {}),
      accounts: s.accounts ?? null,
      limits: (s.limitsBy ?? {})[s.accounts?.current ?? 'main'] ?? s.limits ?? null,
      hello: s.hello,
      stale: true,
      staleAt: s.at,
    });
  },
  apply: (event, data) =>
    set((st) => {
      const patch = applyEvent(st, event, data);
      return patch ?? {};
    }),
  markStale: () => set({ stale: true, staleAt: Date.now(), sessionsSynced: false }),
  setUsage: (u) => set({ usage: u }),
  setUsageReport: (r) => set((st) => ({ usageReports: { ...st.usageReports, [r.days]: r } })),
  setUsageWindow: (w) => set({ usageWindow: w }),
  setLimits: (l, account) =>
    set((st) => {
      const id = account ?? currentAccount(st);
      const limitsBy = { ...st.limitsBy, [id]: l };
      return { limitsBy, limits: limitsBy[currentAccount(st)] ?? null };
    }),
  setAccounts: (a) =>
    set((st) => {
      const ids = new Set(a.accounts.map((x) => x.id));
      const limitsBy = Object.fromEntries(Object.entries(st.limitsBy).filter(([id]) => ids.has(id)));
      return { accounts: a, limitsBy, limits: limitsBy[a.current] ?? null };
    }),
}));

export const home = () => useData.getState().hello?.home ?? null;
