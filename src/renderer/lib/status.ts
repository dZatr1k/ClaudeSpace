// Mapping Claude/tmux state to UI status (DESIGN §5.2): busy | waiting | shell | idle | none | error | offline.
// `shell`: the turn is over and the prompt is free, but a background command Claude started is still running.
import type { ClaudeProc, ClaudeStatus, Session, UiStatus } from '@shared/model';
import { formatClock, formatDuration } from './format';

/** known registry values, the one a session is shown by first */
const ORDER: ClaudeStatus[] = ['waiting', 'busy', 'shell', 'idle'];
const rankOf = (status: ClaudeStatus) => {
  const i = ORDER.indexOf(status);
  return i < 0 ? 9 : i;
};

export function claudeUi(status: ClaudeStatus | null | undefined): UiStatus {
  return status && ORDER.includes(status) ? (status as UiStatus) : 'idle';
}

/** unknown registry values (Claude Code added a new one): shown grey with the raw word */
export function isUnknownStatus(status: ClaudeStatus | null | undefined): boolean {
  return !!status && !ORDER.includes(status);
}

/** Claude is at its empty prompt: a typed command starts at once and approves nothing (the agent checks it again) */
export function atPrompt(status: ClaudeStatus | null | undefined): boolean {
  return status === 'idle' || status === 'shell';
}

export function sessionStatus(s: Session): { ui: UiStatus; raw: ClaudeStatus | null } {
  if (!s.claude.length) return { ui: 'none', raw: null };
  const best = [...s.claude].sort((a, b) => rankOf(a.status) - rankOf(b.status))[0];
  return { ui: claudeUi(best?.status), raw: best?.status ?? null };
}

/** what goes on or asks for something first (waiting, busy, shell), the rest by activity */
export function sortSessions(list: Session[]): Session[] {
  const rank = (s: Session) => {
    const st = sessionStatus(s).raw;
    return st === null ? 3 : Math.min(3, rankOf(st));
  };
  return [...list].sort((a, b) => rank(a) - rank(b) || b.activity - a.activity);
}

/** The Claude a session is "about" (same order as sessionStatus, then the freshest). */
export function primaryClaude(s: Session): ClaudeProc | null {
  return (
    [...s.claude].sort((a, b) => rankOf(a.status) - rankOf(b.status) || b.statusAt - a.statusAt)[0] ?? null
  );
}

/** «думает 2 мин» / «ждёт ответа с 14:05» / «простаивает»; unknown registry values as the raw word. */
export function statusLine(status: ClaudeStatus, statusAt: number, now = Date.now()): string {
  const lasts = (word: string) =>
    statusAt ? `${word} ${formatDuration(Math.max(0, now - statusAt))}` : word;
  if (status === 'busy') return lasts('думает');
  if (status === 'waiting') return statusAt ? `ждёт ответа с ${formatClock(statusAt, now)}` : 'ждёт ответа';
  if (status === 'shell') return lasts('работает в фоне');
  if (status === 'idle') return 'простаивает';
  return String(status);
}
