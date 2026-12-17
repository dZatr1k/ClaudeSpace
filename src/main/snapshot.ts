// Main keeps the last known lists from agent events (for snapshot.json and for late renderer reloads).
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
} from '../shared/model';

export class DataCache {
  sessions: Session[] = [];
  chats = new Map<string, Chat>();
  projects: Project[] = [];
  groups: ProjectGroup[] = [];
  system: SystemStats | null = null;
  doctor: DoctorWarning | null = null;
  usage: Usage | null = null;
  limits: Limits | null = null;
  /** limits of every account by id (BACKLOG 23); "main" is the same as limits */
  limitsBy: Record<string, Limits> = {};
  accounts: AccountList | null = null;
  hello: Hello | null = null;

  load(s: Snapshot | null): void {
    if (!s) return;
    this.sessions = s.sessions ?? [];
    this.chats = new Map((s.chats ?? []).map((c) => [c.id, c]));
    this.projects = s.projects ?? [];
    this.groups = s.groups ?? [];
    this.system = s.system ?? null;
    this.doctor = s.doctor ?? null;
    this.usage = s.usage ?? null;
    this.limits = s.limits ?? null;
    this.limitsBy = s.limitsBy ?? (s.limits ? { main: s.limits } : {});
    this.accounts = s.accounts ?? null;
    this.hello = s.hello ?? null;
  }

  /** apply an agent event; returns true if lists changed */
  apply(event: string, data: unknown): boolean {
    switch (event) {
      case 'hello':
        this.hello = data as Hello;
        return true;
      case 'active_changed':
        this.sessions = (data as { sessions: Session[] }).sessions;
        return true;
      case 'chats_changed': {
        const d = data as { full?: Chat[]; upsert?: Chat[]; remove?: string[] };
        if (d.full) this.chats = new Map(d.full.map((c) => [c.id, c]));
        for (const c of d.upsert ?? []) this.chats.set(c.id, c);
        for (const id of d.remove ?? []) this.chats.delete(id);
        return true;
      }
      case 'projects_changed': {
        const d = data as { full: Project[]; groups?: ProjectGroup[] };
        this.projects = d.full;
        this.groups = d.groups ?? [];
        return true;
      }
      case 'system':
        this.system = data as SystemStats;
        return true;
      case 'doctor_warning':
        this.doctor = data as DoctorWarning;
        return true;
      default:
        return false;
    }
  }

  /** an agent answer worth keeping for the next start: usage, limits of an account, the account list */
  remember(method: string, params: unknown, result: unknown): boolean {
    if (method === 'usage') {
      this.usage = result as Usage;
      return true;
    }
    if (method === 'limits') {
      const acc = (params as { account?: string } | undefined)?.account ?? 'main';
      this.limitsBy = { ...this.limitsBy, [acc]: result as Limits };
      if (acc === 'main') this.limits = result as Limits;
      return true;
    }
    if (
      method === 'accounts' ||
      method === 'account_current' ||
      method === 'account_edit' ||
      method === 'account_remove'
    ) {
      this.accounts = result as AccountList;
      const ids = new Set(this.accounts.accounts.map((a) => a.id));
      this.limitsBy = Object.fromEntries(Object.entries(this.limitsBy).filter(([id]) => ids.has(id)));
      return true;
    }
    return false;
  }

  toSnapshot(): Snapshot {
    return {
      at: Date.now(),
      sessions: this.sessions,
      chats: [...this.chats.values()],
      projects: this.projects,
      groups: this.groups,
      system: this.system,
      doctor: this.doctor,
      usage: this.usage,
      limits: this.limits,
      limitsBy: this.limitsBy,
      accounts: this.accounts,
      hello: this.hello,
    };
  }
}
