// Sign-in of a Claude Code account (BACKLOG 23), outside React so that a dialog re-render never starts a second
// `claude auth login`: start() asks the agent for the link and opens the sign-in window (main), the window's code or
// a pasted one goes to the agent, close() stops an unfinished login on the VM.
import { create } from 'zustand';
import type { Account } from '@shared/model';
import { cleanLoginCode } from '@shared/login';
import { AgentCallError, agent, invoke } from '../bridge';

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
    },
  });
  try {
    const r = await agent('account_login', { account });
    if (!patch(token, { step: 'waiting', url: r.url })) return;
    void openWindow();
  } catch (e) {
    patch(token, { step: 'error', error: errOf(e) });
  }
}

export async function openWindow(): Promise<void> {
  const token = run;
  const url = useLogin.getState().flow?.url;
  if (!url) return;
  patch(token, { windowClosed: false });
  const r = await invoke('login.open', { url });
  if (token !== run) return;
  if (r.ok) await submitCode(r.code);
  else if (r.reason === 'closed') patch(token, { windowClosed: true });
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
