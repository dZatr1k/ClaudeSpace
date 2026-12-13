// Sign-in window for a Claude Code account (BACKLOG 23). claude.ai opens in a window of its own with an in-memory
// browser profile: the user's browser may be signed in to another account, and the authorize page would take that
// one. The window has no preload and no IPC; it only lets main read its address. When it reaches the page with the
// code (…/oauth/code/callback?code&state), main hands "code#state" to the renderer and closes the window; the code is
// single-use and only the waiting `claude auth login` on the VM can trade it (PKCE).
import { BrowserWindow, nativeTheme, session } from 'electron';
import { randomUUID } from 'node:crypto';
import type { LoginWindowResult } from '../shared/ipc';
import { loginCodeFromUrl, loginNavigationAllowed, loginStartAllowed } from '../shared/login';

const TEST = process.env.CLAUDESPACE_LOGIN_TEST === '1';

let current: { win: BrowserWindow; finish: (r: LoginWindowResult) => void } | null = null;

export function openLoginWindow(
  parent: BrowserWindow | null,
  url: string,
  log: (...a: unknown[]) => void,
  devTools = false,
): Promise<LoginWindowResult> {
  if (!loginStartAllowed(url, TEST)) {
    log('[login] refused address');
    return Promise.resolve({ ok: false, reason: 'bad_url' });
  }
  current?.finish({ ok: false, reason: 'replaced' });
  // no "persist:" prefix: cookies live in memory and are gone with this window
  const ses = session.fromPartition(`claudespace-login-${randomUUID()}`);
  ses.setPermissionRequestHandler((_wc, _perm, cb) => cb(false));
  ses.setPermissionCheckHandler(() => false);
  ses.on('will-download', (e) => e.preventDefault());
  const dark = nativeTheme.shouldUseDarkColors;
  const web = {
    session: ses,
    sandbox: true,
    contextIsolation: true,
    nodeIntegration: false,
    webSecurity: true,
    spellcheck: false,
    devTools,
  };
  const win = new BrowserWindow({
    width: 540,
    height: 780,
    minWidth: 420,
    minHeight: 560,
    parent: parent ?? undefined,
    title: 'Вход в Claude',
    autoHideMenuBar: true,
    backgroundColor: dark ? '#121110' : '#FBFAF8',
    webPreferences: web,
  });
  win.setMenu(null);
  return new Promise((resolve) => {
    let done = false;
    const finish = (r: LoginWindowResult) => {
      if (done) return;
      done = true;
      if (current?.win === win) current = null;
      resolve(r);
      if (!win.isDestroyed()) win.destroy();
      void ses.clearStorageData().catch(() => undefined);
    };
    current = { win, finish };
    const wc = win.webContents;
    const look = (u: string, e?: { preventDefault(): void }): boolean => {
      const code = loginCodeFromUrl(u, TEST);
      if (!code) return false;
      e?.preventDefault();
      log('[login] code page reached');
      finish({ ok: true, code });
      return true;
    };
    const guard = (e: { preventDefault(): void }, u: string) => {
      if (look(u, e)) return;
      if (!loginNavigationAllowed(u, TEST)) e.preventDefault();
    };
    wc.on('will-navigate', (e, u) => guard(e, u));
    wc.on('will-redirect', (e, u) => guard(e, u));
    wc.on('will-frame-navigate', (e) => {
      if (!e.isMainFrame) return;
      guard(e, e.url);
    });
    wc.on('did-navigate', (_e, u) => void look(u));
    wc.on('did-redirect-navigation', (_e, u) => void look(u));
    wc.on('will-attach-webview', (e) => e.preventDefault());
    // a popup (Google sign-in) stays in the same in-memory profile and under the same rules
    wc.setWindowOpenHandler(({ url: u }) => {
      if (look(u)) return { action: 'deny' };
      if (!/^https:\/\//i.test(u)) return { action: 'deny' };
      return {
        action: 'allow',
        overrideBrowserWindowOptions: { parent: win, autoHideMenuBar: true, webPreferences: web },
      };
    });
    wc.on('did-create-window', (child) => {
      child.setMenu(null);
      child.webContents.on('will-navigate', (e, u) => {
        if (!loginNavigationAllowed(u, TEST)) e.preventDefault();
      });
      child.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    });
    win.on('closed', () => finish({ ok: false, reason: 'closed' }));
    win.loadURL(url).catch((e: Error) => {
      // ERR_ABORTED: a redirect we stopped at the code page; anything else is shown by the page itself
      if (!done) log('[login] load failed:', e.message);
    });
  });
}

export function closeLoginWindow(): void {
  current?.finish({ ok: false, reason: 'closed' });
}
