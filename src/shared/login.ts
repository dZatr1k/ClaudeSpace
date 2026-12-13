// Claude Code sign-in (BACKLOG 23): where the sign-in window may start and where the code shows up.
// `claude auth login` prints a link to claude.ai; after «Authorize» the browser lands on …/oauth/code/callback with
// ?code=…&state=…, and the page shows "code#state" to copy. That string is what Claude Code waits for.

const START_HOSTS = ['claude.ai', 'claude.com'];
const CODE_HOST = /(^|\.)(claude\.ai|claude\.com|anthropic\.com)$/;
const PART = /^[A-Za-z0-9._~-]{8,1024}$/;

function parse(raw: string): URL | null {
  try {
    const u = new URL(raw);
    return u.username || u.password ? null : u;
  } catch {
    return null;
  }
}

/** test: also http://127.0.0.1 (the e2e serves its own sign-in page; main allows it only with CLAUDESPACE_LOGIN_TEST=1) */
function loopback(u: URL, test: boolean): boolean {
  return test && u.protocol === 'http:' && u.hostname === '127.0.0.1';
}

/** the link the agent got from Claude Code: https://claude.ai/… or https://claude.com/… */
export function loginStartAllowed(raw: string, test = false): boolean {
  const u = parse(raw);
  if (!u) return false;
  return (u.protocol === 'https:' && !u.port && START_HOSTS.includes(u.hostname)) || loopback(u, test);
}

/** pages the sign-in window may show: any https page (the account may sign in through Google or SSO) */
export function loginNavigationAllowed(raw: string, test = false): boolean {
  const u = parse(raw);
  return !!u && (u.protocol === 'https:' || loopback(u, test) || raw === 'about:blank');
}

/** "code#state" when the address is the page that shows the sign-in code, else null */
export function loginCodeFromUrl(raw: string, test = false): string | null {
  const u = parse(raw);
  if (!u) return null;
  const host = (u.protocol === 'https:' && CODE_HOST.test(u.hostname)) || loopback(u, test);
  if (!host || !/\/oauth\/code\/callback\/?$/.test(u.pathname)) return null;
  const code = u.searchParams.get('code');
  const state = u.searchParams.get('state');
  if (!code || !state || !PART.test(code) || !PART.test(state)) return null;
  return `${code}#${state}`;
}

/** what the user pasted from the sign-in page: trimmed, or null when it cannot be a code */
export function cleanLoginCode(raw: string): string | null {
  const s = raw.trim();
  return /^[A-Za-z0-9._~-]{8,1024}(#[A-Za-z0-9._~-]{8,1024})?$/.test(s) ? s : null;
}
