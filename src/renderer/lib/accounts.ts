// Claude Code accounts (BACKLOG 23): what a row of the account list says about the login and the limits.
import type { Account, AccountColor, AccountList, Limits, Session } from '@shared/model';
import { ACCOUNT_COLORS } from '@shared/protocol';
import { t } from '../i18n/ru';
import { formatLeftMs, statusLimits } from './limits';
import type { StatusBarLimit } from './limits';

const A = () => t.accounts;
/** a login that runs out within this time is mentioned in the list */
export const EXPIRY_WARN_MS = 7 * 86_400_000;

export type Tone = 'normal' | 'warning' | 'critical';

export interface LoginNote {
  text: string;
  tone: Tone;
  /** the account needs «Войти» to work */
  needsLogin: boolean;
}

/** what to say about the login; null when there is nothing to say (logged in, not running out soon) */
export function loginNote(a: Account, now = Date.now()): LoginNote | null {
  if (a.statusError === 'no_claude') return { text: A().noClaude, tone: 'critical', needsLogin: false };
  if (a.statusError) return { text: A().statusFailed, tone: 'warning', needsLogin: false };
  if (!a.loggedIn) return { text: A().notLoggedIn, tone: 'warning', needsLogin: true };
  if (a.loginExpiresAt !== null && a.loginExpiresAt <= now)
    return { text: A().expired, tone: 'warning', needsLogin: true };
  if (a.loginExpiresAt !== null && a.loginExpiresAt - now < EXPIRY_WARN_MS)
    return { text: A().expiresIn(formatLeftMs(a.loginExpiresAt - now)), tone: 'warning', needsLogin: false };
  return null;
}

/** «5 ч: 34% · неделя: 5%», its level and the meters (as in the status bar); without numbers: why (short), the full
 * reason as the tip and no meters */
export function limitsLine(
  l: Limits | undefined,
  now = Date.now(),
): { text: string; tone: Tone; tip: string | null; bars: StatusBarLimit[] } {
  const s = statusLimits(l ?? null, now);
  if (s) return { text: s.text, tone: s.severity, tip: s.tip, bars: s.bars };
  if (!l || l.ok) return { text: A().noLimits, tone: 'normal', tip: null, bars: [] };
  const code = l.error ?? 'helper';
  return {
    text: A().limitsError[code] ?? A().limitsFailed,
    tone: 'normal',
    tip: t.limits.errors[code] ?? null,
    bars: [],
  };
}

export function accountName(list: AccountList | null, id: string | null | undefined): string {
  const a = list?.accounts.find((x) => x.id === (id ?? 'main'));
  return a?.name ?? (id && id !== 'main' ? id : A().mainName);
}

/** another account with the same e-mail (the user signed in to one account twice) */
export function duplicateOf(list: AccountList | null, a: Account): Account | null {
  if (!a.email) return null;
  const email = a.email.toLowerCase();
  return list?.accounts.find((x) => x.id !== a.id && x.email?.toLowerCase() === email) ?? null;
}

/** show account names in the status bar and the session list only when there is more than one */
export function several(list: AccountList | null): boolean {
  return (list?.accounts.length ?? 0) > 1;
}

/**
 * The status bar shows ccusage's estimate only when there is nothing better: one account and no real limits
 * (BACKLOG 24). ccusage counts every account's chats together, they share ~/.claude/projects.
 */
export function needsUsageEstimate(list: AccountList | null, limits: Limits | null): boolean {
  return !several(list) && !limits?.items.length;
}

const EMAIL = /^[^\s@<>"]{1,64}@[^\s@<>"]{1,190}\.[^\s@<>"]{1,63}$/;
export function validEmail(s: string): boolean {
  return EMAIL.test(s.trim());
}

/** what a badge needs; an account removed while its sessions still run has only its id */
export type BadgeAccount = Pick<Account, 'id' | 'name' | 'color' | 'mark'>;

/** the name's first character, in capitals («Рабочий» → «Р») */
export function defaultMark(name: string): string {
  return (Array.from(name.trim())[0] ?? '?').toLocaleUpperCase('ru');
}

/** the badge's characters: the mark the user chose, else the name's first letter */
export function accountMark(a: Pick<Account, 'name' | 'mark'>): string {
  return a.mark?.trim() || defaultMark(a.name);
}

export function accountColor(a: Pick<Account, 'color'>): AccountColor {
  return (ACCOUNT_COLORS as readonly string[]).includes(a.color) ? a.color : 'gray';
}

/** a mark the agent takes: empty (the first letter) or one or two characters without spaces */
export function validMark(s: string): boolean {
  const v = s.trim();
  return v === '' || (Array.from(v).length <= 2 && !/[\s\p{C}]/u.test(v));
}

/** the account a session runs Claude Code on, shown only when there are several: the one the app started it with,
 * else the main one when Claude runs in it; null for a plain shell (its account means nothing) */
export function sessionAccount(
  list: AccountList | null,
  s: Pick<Session, 'account' | 'claude'> | null | undefined,
): BadgeAccount | null {
  if (!s || !list || !several(list)) return null;
  const id = s.account ?? (s.claude.length ? 'main' : null);
  if (!id) return null;
  return list.accounts.find((a) => a.id === id) ?? { id, name: id, color: 'gray', mark: null };
}
