// Sign-in of a Claude Code account (BACKLOG 23), outside React so that a dialog re-render never starts a second
// `claude auth login`: start() asks the agent for the link and opens the sign-in window (main), the window's code or
// a pasted one goes to the agent, close() stops an unfinished login on the VM.
// Or the browser on the VM's desktop (RDP): the agent opens the link Claude Code gave its $BROWSER there, the page
// returns the code to Claude Code by itself, and we wait for the login to end (account_login_wait). The choice is
// remembered: the next sign-in opens the same way.
import { create } from 'zustand';
import type { Account } from '@shared/model';
import { cleanLoginCode } from '@shared/login';
import { AgentCallError, agent, invoke } from '../bridge';
import { t } from '../i18n/ru';

export type LoginStep = 'starting' | 'waiting' | 'checking' | 'done' | 'error';

export interface LoginFlow {
  account: string;
  step: LoginStep;
  url: string | null;
  /** the sign-in window was closed without a code */
  windowClosed: boolean;
  /** the pasted text cannot be a code */
  codeBad: boolean;
  error: { text: string; detail: string | null } | null;
  done: Account | null;
  /** where the sign-in page is: the app's window, the browser on the VM (RDP), or not opened yet */
  where: 'app' | 'vm' | null;
  /** the browser on the VM: opening, its answer, or why it did not open */
  vm: { busy: boolean; private: boolean; browser: string | null; error: string | null };
}

const WHERE_KEY = 'cs.loginWhere';

/** where the last sign-in was opened (this PC); 'app' by default */
export function preferredWhere(): 'app' | 'vm' {
  try {
    return localStorage.getItem(WHERE_KEY) === 'vm' ? 'vm' : 'app';
  } catch {
    return 'app';
  }
}

function remember(where: 'app' | 'vm'): void {
  try {
    localStorage.setItem(WHERE_KEY, where);
  } catch {
    /* no storage: ask again next time */
  }
}

interface LoginStore {
  flow: LoginFlow | null;
}

export const useLogin = create<LoginStore>(() => ({ flow: null }));

let run = 0;
let onDone: ((a: Account) => void) | null = null;

function patch(token: number, p: Partial<LoginFlow>): boolean {
  if (token !== run) return false;
  const f = useLogin.getState().flow;
  if (!f) return false;
  useLogin.setState({ flow: { ...f, ...p } });
  return true;
}

function errOf(e: unknown): { text: string; detail: string | null } {
  const text = e instanceof AgentCallError ? e.message : (e as Error)?.message || String(e);
  const d = e instanceof AgentCallError ? (e.payload.data as { detail?: unknown } | undefined) : undefined;
  return { text, detail: typeof d?.detail === 'string' && d.detail ? d.detail : null };
}

/** after a successful sign-in (the caller refreshes the account list and limits) */
export function onLoginDone(cb: (a: Account) => void): void {
  onDone = cb;
}

export async function startLogin(account: string): Promise<void> {
  const token = ++run;
  useLogin.setState({
    flow: {
      account,
      step: 'starting',
      url: null,
      windowClosed: false,
      codeBad: false,
      error: null,
      done: null,
      where: null,
      vm: { busy: false, private: false, browser: null, error: null },
    },
  });
  try {
    const r = await agent('account_login', { account });
    if (!patch(token, { step: 'waiting', url: r.url })) return;
    if (preferredWhere() === 'vm') void openOnVm();
    else void openWindow();
  } catch (e) {
    patch(token, { step: 'error', error: errOf(e) });
  }
}

export async function openWindow(): Promise<void> {
  const token = run;
  const url = useLogin.getState().flow?.url;
  if (!url) return;
  patch(token, { windowClosed: false, where: 'app' });
  remember('app');
  const r = await invoke('login.open', { url });
  if (token !== run) return;
  if (r.ok) await submitCode(r.code);
  else if (r.reason === 'closed') patch(token, { windowClosed: true });
}

/** open the sign-in in the browser of the VM's desktop, then wait until Claude Code says the login is over */
export async function openOnVm(): Promise<void> {
  const token = run;
  const f = useLogin.getState().flow;
  if (!f || f.step !== 'waiting' || f.vm.busy) return;
  void invoke('login.close');
  patch(token, { where: 'vm', windowClosed: false, vm: { ...f.vm, busy: true, error: null } });
  remember('vm');
  try {
    const r = await agent('account_login_open', { account: f.account });
    if (!patch(token, { vm: { busy: false, private: r.private, browser: r.browser, error: null } })) return;
  } catch (e) {
    patch(token, { vm: { busy: false, private: false, browser: null, error: errOf(e).text } });
    return;
  }
  if (waitingFor !== token) void waitForVm(token, f.account);
}

/** the sign-in whose end is being waited for (one loop per sign-in; an older loop stops after its call) */
let waitingFor = -1;

async function waitForVm(token: number, account: string): Promise<void> {
  waitingFor = token;
  try {
    while (token === run && useLogin.getState().flow?.step === 'waiting') {
      const r = await agent('account_login_wait', { account, wait: 20 });
      if (token !== run || useLogin.getState().flow?.step !== 'waiting') return;
      if (r.state === 'done') {
        if (patch(token, { step: 'done', done: r.account })) onDone?.(r.account);
        return;
      }
      if (r.state === 'gone') {
        patch(token, { step: 'error', error: { text: t.accounts.vmGone, detail: null } });
        return;
      }
    }
  } catch (e) {
    if (token === run && useLogin.getState().flow?.step === 'waiting')
      patch(token, { step: 'error', error: errOf(e) });
  } finally {
    if (waitingFor === token) waitingFor = -1;
  }
}

export async function submitCode(raw: string): Promise<void> {
  const token = run;
  const f = useLogin.getState().flow;
  if (!f || f.step !== 'waiting') return;
  const code = cleanLoginCode(raw);
  if (!code) {
    patch(token, { codeBad: true });
    return;
  }
  patch(token, { step: 'checking', codeBad: false });
  void invoke('login.close');
  try {
    const r = await agent('account_login_code', { account: f.account, code });
    if (patch(token, { step: 'done', done: r.account })) onDone?.(r.account);
  } catch (e) {
    patch(token, { step: 'error', error: errOf(e) });
  }
}

export function clearCodeError(): void {
  patch(run, { codeBad: false });
}

/** the dialog closed: the window goes, an unfinished `claude auth login` on the VM is stopped */
export function closeLogin(): void {
  const f = useLogin.getState().flow;
  run++;
  useLogin.setState({ flow: null });
  void invoke('login.close');
  if (f && f.step !== 'done')
    void agent('account_login_cancel', { account: f.account }).catch(() => undefined);
}
