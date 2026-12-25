// Claude Code accounts (BACKLOG 23): the sign-in addresses main accepts, the code it takes from the page, and what a
// row of the account list says.
import { describe, expect, it } from 'vitest';
import type { Account, AccountList, Limits } from '../../src/shared/model';
import {
  cleanLoginCode,
  loginCodeFromUrl,
  loginNavigationAllowed,
  loginStartAllowed,
} from '../../src/shared/login';
import {
  accountColor,
  accountMark,
  accountName,
  defaultMark,
  duplicateOf,
  sessionAccount,
  validMark,
  limitsLine,
  loginNote,
  needsUsageEstimate,
  several,
  validEmail,
} from '../../src/renderer/lib/accounts';
import { applyEvent, currentAccount, useData } from '../../src/renderer/stores/data';

const now = new Date(2026, 11, 13, 20, 40, 0).getTime();
const DAY = 86_400_000;

const acc = (x: Partial<Account>): Account => ({
  id: 'main',
  name: 'Основной',
  color: 'gray',
  mark: null,
  main: true,
  current: true,
  dir: '/home/u/.claude',
  email: 'main@example.com',
  plan: 'pro',
  loggedIn: true,
  loginExpiresAt: now + 30 * DAY,
  statusError: null,
  loginPending: false,
  ...x,
});

const limits = (session: number, week: number): Limits => ({
  ok: true,
  plan: 'pro',
  tier: null,
  items: [
    {
      kind: 'session',
      group: 'session',
      percent: session,
      resetsAt: now + 3_600_000,
      severity: 'normal',
      active: true,
      scope: null,
    },
    {
      kind: 'weekly_all',
      group: 'weekly',
      percent: week,
      resetsAt: now + 2 * DAY,
      severity: week >= 90 ? 'critical' : 'normal',
      active: false,
      scope: null,
    },
  ],
  at: now,
  checkedAt: now,
});

describe('sign-in addresses', () => {
  it('starts only at claude.ai or claude.com over https', () => {
    expect(loginStartAllowed('https://claude.ai/oauth/authorize?z-abc&login_hint=a%40b.c')).toBe(true);
    expect(loginStartAllowed('https://claude.com/cai/oauth/authorize?code=true')).toBe(true);
    expect(loginStartAllowed('http://claude.ai/oauth/authorize')).toBe(false);
    expect(loginStartAllowed('https://claude.ai.evil.com/oauth')).toBe(false);
    expect(loginStartAllowed('https://user:pw@claude.ai/oauth')).toBe(false);
    expect(loginStartAllowed('https://claude.ai:8443/oauth')).toBe(false);
    expect(loginStartAllowed('file:///etc/passwd')).toBe(false);
    expect(loginStartAllowed('not a url')).toBe(false);
    // the e2e page, only in test mode
    expect(loginStartAllowed('http://127.0.0.1:5000/oauth/authorize')).toBe(false);
    expect(loginStartAllowed('http://127.0.0.1:5000/oauth/authorize', true)).toBe(true);
    expect(loginStartAllowed('http://localhost:5000/oauth/authorize', true)).toBe(false);
  });

  it('lets the window browse https pages only', () => {
    expect(loginNavigationAllowed('https://accounts.google.com/o/oauth2')).toBe(true);
    expect(loginNavigationAllowed('http://example.com/')).toBe(false);
    expect(loginNavigationAllowed('javascript:alert(1)')).toBe(false);
    expect(loginNavigationAllowed('about:blank')).toBe(true);
  });

  it('takes code#state from the page that shows the code', () => {
    const code = 'Abc123_-xyzABCDEFG';
    const state = 'St4te-abcdefgh';
    expect(
      loginCodeFromUrl(`https://platform.claude.com/oauth/code/callback?code=${code}&state=${state}`),
    ).toBe(`${code}#${state}`);
    expect(
      loginCodeFromUrl(`https://console.anthropic.com/oauth/code/callback?code=${code}&state=${state}`),
    ).toBe(`${code}#${state}`);
    // not the code page, not an Anthropic host, a part missing or odd
    expect(loginCodeFromUrl(`https://claude.ai/oauth/authorize?code=${code}&state=${state}`)).toBeNull();
    expect(loginCodeFromUrl(`https://evil.com/oauth/code/callback?code=${code}&state=${state}`)).toBeNull();
    expect(loginCodeFromUrl(`https://claude.ai/oauth/code/callback?code=${code}`)).toBeNull();
    expect(
      loginCodeFromUrl(`https://claude.ai/oauth/code/callback?code=a%20b%20c%20d%20e&state=${state}`),
    ).toBeNull();
    expect(loginCodeFromUrl(`http://localhost:3333/callback?code=${code}&state=${state}`)).toBeNull();
    expect(
      loginCodeFromUrl(`http://127.0.0.1:5000/oauth/code/callback?code=${code}&state=${state}`),
    ).toBeNull();
    expect(
      loginCodeFromUrl(`http://127.0.0.1:5000/oauth/code/callback?code=${code}&state=${state}`, true),
    ).toBe(`${code}#${state}`);
  });

  it('accepts a pasted code, trimmed', () => {
    expect(cleanLoginCode('  94TEFKjqxYhu#yxsChzPy5sat \n')).toBe('94TEFKjqxYhu#yxsChzPy5sat');
    expect(cleanLoginCode('short')).toBeNull();
    expect(cleanLoginCode('has spaces in it#and more')).toBeNull();
    expect(cleanLoginCode('https://claude.ai/x#y')).toBeNull();
  });
});

describe('account rows', () => {
  it('says nothing about a fresh login', () => {
    expect(loginNote(acc({}), now)).toBeNull();
  });

  it('names a missing, expired or soon expiring login', () => {
    expect(loginNote(acc({ loggedIn: false }), now)).toEqual({
      text: 'Вход не выполнен',
      tone: 'warning',
      needsLogin: true,
    });
    expect(loginNote(acc({ loginExpiresAt: now - 1000 }), now)?.text).toBe('Вход истёк');
    expect(loginNote(acc({ loginExpiresAt: now + 3 * DAY + 4 * 3_600_000 }), now)).toEqual({
      text: 'вход истекает через 3 д 4 ч',
      tone: 'warning',
      needsLogin: false,
    });
    expect(loginNote(acc({ statusError: 'no_claude' }), now)?.tone).toBe('critical');
  });

  it('shows the limits in short, with their level', () => {
    expect(limitsLine(limits(34.4, 4.6), now)).toMatchObject({
      text: '5 ч: 34% · неделя: 5%',
      tone: 'normal',
      bars: [
        { label: '5 ч', percent: 34.4, severity: 'normal' },
        { label: 'неделя', percent: 4.6, severity: 'normal' },
      ],
    });
    expect(limitsLine(limits(0, 99.2), now)).toMatchObject({
      text: '5 ч: 0% · неделя: 99%',
      tone: 'critical',
    });
    expect(limitsLine(undefined, now)).toEqual({
      text: 'лимиты пока неизвестны',
      tone: 'normal',
      tip: null,
      bars: [],
    });
    // no numbers: why, in short, and the full reason as the tip
    const noLogin: Limits = { ...limits(0, 0), ok: false, items: [], error: 'no_login' };
    expect(limitsLine(noLogin, now)).toMatchObject({ text: 'лимиты не видны: нет входа', bars: [] });
    expect(limitsLine(noLogin, now).tip).toContain('Claude Code не вошёл в этот аккаунт');
    expect(limitsLine({ ...noLogin, error: 'format' }, now).text).toBe('лимиты не прочитались');
  });

  it('finds names, duplicates and whether to show them at all', () => {
    const list: AccountList = {
      current: 'work',
      accounts: [
        acc({}),
        acc({ id: 'work', name: 'Рабочий', main: false, email: 'w@example.com' }),
        acc({ id: 'twice', name: 'Ещё раз', main: false, email: 'W@example.com' }),
      ],
    };
    expect(accountName(list, 'work')).toBe('Рабочий');
    expect(accountName(list, null)).toBe('Основной');
    expect(accountName(null, 'gone')).toBe('gone');
    expect(duplicateOf(list, list.accounts[2]!)?.id).toBe('work');
    expect(duplicateOf(list, list.accounts[0]!)).toBeNull();
    expect(several(list)).toBe(true);
    expect(several({ current: 'main', accounts: [acc({})] })).toBe(false);
    // ccusage runs only for one account without real limits: nothing else shows its answer
    const one: AccountList = { current: 'main', accounts: [acc({})] };
    const real = { items: [{ kind: 'session' }] } as unknown as Limits;
    expect(needsUsageEstimate(one, null)).toBe(true);
    expect(needsUsageEstimate(null, { items: [] } as unknown as Limits)).toBe(true);
    expect(needsUsageEstimate(one, real)).toBe(false);
    expect(needsUsageEstimate(list, null)).toBe(false);
    expect(validEmail('a@b.co')).toBe(true);
    expect(validEmail('a@b')).toBe(false);
  });
});

describe('limits by account in the store', () => {
  it('keeps the current account in limits and drops removed accounts', () => {
    const st = useData.getState();
    st.setAccounts({ current: 'main', accounts: [acc({})] });
    st.setLimits(limits(10, 20), 'main');
    st.setLimits(limits(1, 99), 'work');
    expect(useData.getState().limits?.items[0]?.percent).toBe(10);
    st.setAccounts({
      current: 'work',
      accounts: [acc({ current: false }), acc({ id: 'work', main: false, current: true })],
    });
    expect(currentAccount(useData.getState())).toBe('work');
    expect(useData.getState().limits?.items[0]?.percent).toBe(1);
    st.setAccounts({ current: 'main', accounts: [acc({})] });
    expect(Object.keys(useData.getState().limitsBy)).toEqual(['main']);
    // without an id: the current account
    st.setLimits(limits(55, 1));
    expect(useData.getState().limitsBy.main?.items[0]?.percent).toBe(55);
    expect(applyEvent(useData.getState(), 'accounts_unknown_event', {})).toBeNull();
  });
});

describe('account badges', () => {
  it('shows the chosen mark, else the first letter of the name', () => {
    expect(defaultMark('рабочий')).toBe('Р');
    expect(defaultMark('  work')).toBe('W');
    expect(defaultMark('🏠 home')).toBe('🏠');
    expect(defaultMark('')).toBe('?');
    expect(accountMark({ name: 'Рабочий', mark: null })).toBe('Р');
    expect(accountMark({ name: 'Рабочий', mark: ' W2 ' })).toBe('W2');
    expect(accountMark({ name: 'Рабочий', mark: '' })).toBe('Р');
  });
  it('takes one or two characters without spaces, emoji included', () => {
    for (const ok of ['', '  ', 'Р', 'W2', '🏠', '🏠1']) expect(validMark(ok), ok).toBe(true);
    for (const bad of ['abc', 'a b', 'a\u0007', '\u200b']) expect(validMark(bad), bad).toBe(false);
  });
  it('falls back to gray for a color it does not know', () => {
    expect(accountColor({ color: 'teal' })).toBe('teal');
    expect(accountColor({ color: 'neon' as never })).toBe('gray');
  });
  it('marks a session with its account only when there are several', () => {
    const one: AccountList = { current: 'main', accounts: [acc({})] };
    const two: AccountList = {
      current: 'main',
      accounts: [acc({}), acc({ id: 'work', name: 'Рабочий', main: false, current: false, color: 'violet' })],
    };
    const claude = [
      { chatId: 'c', status: 'idle', pid: 1, window: null, pane: null, name: null, statusAt: 0 },
    ];
    expect(sessionAccount(one, { account: null, claude })).toBeNull();
    expect(sessionAccount(two, { account: 'work', claude: [] })?.name).toBe('Рабочий');
    // Claude in a session the app did not mark runs on the main account; a plain shell has none
    expect(sessionAccount(two, { account: null, claude })?.id).toBe('main');
    expect(sessionAccount(two, { account: null, claude: [] })).toBeNull();
    // an account removed while its session still runs: its id, gray
    expect(sessionAccount(two, { account: 'gone', claude })).toEqual({
      id: 'gone',
      name: 'gone',
      color: 'gray',
      mark: null,
    });
  });
});
