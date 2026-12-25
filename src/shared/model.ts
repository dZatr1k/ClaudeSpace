// Types shared by main and renderer (docs/DESIGN.md §8). The agent sends the same shapes (camelCase).

export type ClaudeStatus = 'busy' | 'waiting' | 'shell' | 'idle' | (string & {}); // unknown values must not break the UI
export type UiStatus = 'busy' | 'waiting' | 'shell' | 'idle' | 'none' | 'error' | 'offline';

export interface ClaudeProc {
  chatId: string;
  status: ClaudeStatus;
  pid: number;
  window: string | null;
  pane: string | null;
  name: string | null;
  statusAt: number;
}

export interface Session {
  name: string;
  attached: number;
  activity: number;
  windows: number;
  path: string;
  command: string;
  claude: ClaudeProc[];
  /** the Claude Code account (BACKLOG 23): the one its first Claude process runs on (CLAUDE_CONFIG_DIR, read by the
   * agent), else the one the app started the session with; null: neither is known (the main one, or a plain shell) */
  account?: string | null;
}

export interface ChatOpen {
  session: string | null;
  window: string | null;
  status: ClaudeStatus;
  pid?: number;
}

export interface Chat {
  id: string;
  project: string | null;
  title: string;
  titleSource: 'custom' | 'alias' | 'ai' | 'summary' | 'prompt' | 'none';
  firstPrompt: string | null;
  prompts: number;
  promptsApprox: boolean;
  branch: string | null;
  linesAdded: number | null;
  linesRemoved: number | null;
  firstAt: number | null;
  lastAt: number;
  sizeBytes: number;
  claudeVersion: string | null;
  archived: boolean;
  open: ChatOpen | null;
}

export interface ChatMessage {
  role: 'user' | 'assistant';
  text: string;
  at: number | null;
}

export interface GitSummary {
  branch: string;
  dirty: boolean;
  aheadBehind: string;
}
export interface GitDetails extends GitSummary {
  changes: { status: string; file: string }[];
  log: { hash: string; subject: string; at: number }[];
}

/** tmux client attached to a session (`tmux list-clients`). */
export interface TmuxClient {
  tty: string;
  term: string;
  activity: number; // ms
  created: number; // ms
  size: string; // '120x40'
}

/** One Claude running in a session: chat + cheap facts from the transcript tail (DESIGN §7.4 session_preview). */
export interface SessionClaudeInfo {
  chatId: string;
  chat: Chat | null; // null: no transcript yet (new chat without prompts)
  lastPrompt: { text: string; at: number | null } | null;
  model: string | null;
  context: { tokens: number; output: number } | null; // usage of the last assistant message
}

export interface SessionDetails {
  session: Session;
  created: number | null; // ms, tmux session_created
  clients: TmuxClient[];
  git: GitSummary | null;
  claude: SessionClaudeInfo[];
}

export interface Project {
  path: string;
  name: string;
  isHome: boolean;
  git: GitSummary | null;
  lastAt: number;
  chatCount: number;
  liveSession: string | null;
  liveStatus: ClaudeStatus | null;
  /** id of its group in the project list (BACKLOG 21); absent from agents before groups */
  group?: string | null;
}

/** a group of projects in the list (BACKLOG 21): only a name, nothing moves on disk */
export interface ProjectGroup {
  id: string;
  name: string;
  collapsed: boolean;
}

export interface Usage {
  ok: boolean;
  block: {
    tokens: number;
    costUsd: number;
    leftMin: number | null;
    models: string[];
    tpm: number | null;
  } | null;
  days: { day: string; tokens: number; costUsd: number }[];
  weekTokens: number;
  at: number;
  error?: string;
}

/** One subscription limit as Claude Code's /usage shows it (agent `limits`, limits.py, BACKLOG 24). */
export interface LimitItem {
  /** session (the 5-hour window), weekly_all, weekly_opus, weekly_sonnet…; an unknown kind is shown by its id */
  kind: string;
  group: string | null;
  /** 0-100 (can pass 100 with extra usage) */
  percent: number;
  /** when the limit resets (ms), rounded to the minute */
  resetsAt: number | null;
  severity: 'normal' | 'warning' | 'critical';
  active: boolean;
  scope: string | null;
}

export type LimitsError =
  'no_login' | 'expired' | 'denied' | 'http' | 'network' | 'format' | 'bad_dir' | 'helper';

export interface Limits {
  /** the last check succeeded */
  ok: boolean;
  /** subscriptionType from Claude Code's login: pro, max… */
  plan: string | null;
  tier: string | null;
  /** the last good limits; when ok is false they are older, see at */
  items: LimitItem[];
  /** when items were read (ms); null: never */
  at: number | null;
  /** the last attempt (ms) */
  checkedAt: number;
  error?: LimitsError;
  detail?: string;
}

/** badge colors of accounts (tokens --acc-*); the agent's accounts.COLORS */
export type AccountColor = 'gray' | 'violet' | 'teal' | 'pink' | 'indigo' | 'lime';

/** A Claude Code account (BACKLOG 23): the main one (~/.claude) or a folder in ~/.claude-accounts. */
export interface Account {
  /** "main" or the folder name */
  id: string;
  name: string;
  /** the badge: its color (the agent picks a free one until the user chooses) and 1-2 characters (null: the
   * name's first letter) */
  color: AccountColor;
  mark: string | null;
  main: boolean;
  /** new chats start with this account when nobody names one */
  current: boolean;
  /** CLAUDE_CONFIG_DIR (the main account: ~/.claude, started without it) */
  dir: string;
  email: string | null;
  /** subscriptionType: pro, max… */
  plan: string | null;
  loggedIn: boolean;
  /** when the login runs out if Claude Code does not renew it (ms) */
  loginExpiresAt: number | null;
  /** `claude auth status` failed: no_claude, status */
  statusError: string | null;
  /** a `claude auth login` of this account waits for its code */
  loginPending: boolean;
}

export interface AccountList {
  accounts: Account[];
  current: string;
}

export interface DoctorField {
  key: string;
  label: string;
  level: 'ok' | 'warn' | 'fail';
  found: number;
  total: number;
  note?: string;
}
export interface Doctor {
  level: 'ok' | 'warn' | 'error';
  claudeVersion: string | null;
  knownGood: string | null;
  problems: string[];
  fields: DoctorField[];
  registry: { live: number; missing: string[] };
  tools: { name: string; ok: boolean; detail: string }[];
  checkedAt: number;
  message?: string;
}

export interface TopProcess {
  pid: number;
  cpu: number;
  mem: number;
  rssMb: number;
  command: string;
}

export interface SystemStats {
  load: [number, number, number];
  cpuPct: number;
  memPct: number;
  memUsedMb: number;
  memTotalMb: number;
  diskPct: number;
  uptimeSec: number;
  claudeVersion: string | null;
  tmuxService: string;
  moshCount: number;
  top?: TopProcess[];
}

export interface DoctorWarning {
  level: 'ok' | 'warn' | 'error';
  message: string;
}

export interface Hello {
  protocol: number;
  agent: string;
  hash: string | null;
  python: string;
  host: string;
  user: string;
  home: string;
  claudeVersion: string | null;
  tmux: string | null;
  /** rows the tmux status line takes and whether it is at the top (absent: older agent) */
  tmuxStatus?: { lines: number; top: boolean };
  capabilities: string[];
  warnings: string[];
}

// ---------------------------------------------------------------- app state
export type ConnStep = 'config' | 'auth' | 'hostkey' | 'agent';
export type NeedsUserReason =
  | 'agent-empty'
  | 'agent-down'
  | 'passphrase'
  | 'hostkey-new'
  | 'hostkey-mismatch'
  | 'auth-rejected'
  | 'config'
  | 'agent-missing-deps';

export type ConnState =
  | { kind: 'idle' }
  | { kind: 'connecting'; step: ConnStep; attempt: number; detail?: string }
  | {
      kind: 'needs-user';
      reason: NeedsUserReason;
      detail?: string;
      fingerprint?: string;
      host?: string;
    }
  | { kind: 'online'; since: number; rttMs: number | null; agent: string; host: string }
  | { kind: 'offline'; since: number; retryAt: number; attempt: number; error: string };

export type TabKind = 'tmux' | 'shell' | 'lazygit' | 'clone' | 'yazi';
export type TermState = 'connecting' | 'live' | 'detached' | 'offline' | 'ended' | 'error' | 'exited';

export interface Tab {
  id: string;
  kind: TabKind;
  session: string | null;
  chatId: string | null;
  cwd: string;
  title: string;
  term: TermState;
  error?: string;
  exitCode?: number | null;
  /** for kind 'clone': destination folder */
  dest?: string;
  /** for kind 'clone': repository URL */
  url?: string;
}

export interface WorkspaceLayout {
  sidebarWidth: number;
  sidebarOpen: boolean;
  rightWidth: number;
  rightOpen: boolean;
  rightTab: 'info' | 'files' | 'git' | 'ports';
  sidebarTab: 'projects' | 'chats' | 'archive';
}

export interface WindowBounds {
  x: number;
  y: number;
  width: number;
  height: number;
  maximized: boolean;
}

export interface Workspace {
  version: 1;
  tabs: Pick<Tab, 'id' | 'kind' | 'session' | 'chatId' | 'cwd' | 'title'>[];
  activeTabId: string | null;
  /** split view (lib/panes.ts): layout and the tab id per pane; missing in older files = one tab */
  split?: 'single' | 'cols' | 'rows' | 'grid';
  panes?: (string | null)[];
  layout: WorkspaceLayout;
  window: WindowBounds | null;
}

export type Selection =
  { kind: 'session'; name: string } | { kind: 'chat'; id: string } | { kind: 'project'; path: string } | null;

/** Last known lists (userData/cache/snapshot.json): shown greyed out until the first sync. */
export interface Snapshot {
  at: number;
  sessions: Session[];
  chats: Chat[];
  projects: Project[];
  /** absent in snapshots written before groups (BACKLOG 21) */
  groups?: ProjectGroup[];
  system: SystemStats | null;
  doctor: DoctorWarning | null;
  usage: Usage | null;
  /** absent in snapshots written before 0.7.13 */
  limits?: Limits | null;
  /** limits of every account by id (BACKLOG 23); absent before 0.7.13 */
  limitsBy?: Record<string, Limits>;
  accounts?: AccountList | null;
  hello: Hello | null;
}
