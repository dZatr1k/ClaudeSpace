// Claude Code accounts (BACKLOG 23): what a row of the account list says about the login and the limits.
import type { Account, AccountList, Limits } from '@shared/model';
import { t } from '../i18n/ru';
import { formatLeftMs, statusLimits } from './limits';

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

/** «5 ч: 34% · неделя: 5%» and its level; without numbers: why (short) and the full reason as the tip */
export function limitsLine(
  l: Limits | undefined,
  now = Date.now(),
): { text: string; tone: Tone; tip: string | null } {
  const s = statusLimits(l ?? null, now);
  if (s) return { text: s.text, tone: s.severity, tip: s.tip };
  if (!l || l.ok) return { text: A().noLimits, tone: 'normal', tip: null };
  const code = l.error ?? 'helper';
  return {
    text: A().limitsError[code] ?? A().limitsFailed,
    tone: 'normal',
    tip: t.limits.errors[code] ?? null,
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

const EMAIL = /^[^\s@<>"]{1,64}@[^\s@<>"]{1,190}\.[^\s@<>"]{1,63}$/;
export function validEmail(s: string): boolean {
  return EMAIL.test(s.trim());
}
