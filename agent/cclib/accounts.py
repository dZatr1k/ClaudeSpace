"""Claude Code accounts (BACKLOG 23): several logins side by side, each in its own CLAUDE_CONFIG_DIR.

The main account is ~/.claude, started without CLAUDE_CONFIG_DIR (with it, Claude Code would look for .claude.json in
the wrong place). Every other account lives in ~/.claude-accounts/<id>: its own login (.credentials.json, which the
agent never opens) and .claude.json. Everything else in that folder is a symlink into ~/.claude, so chats,
instructions, settings, hooks, skills and plugins stay shared and the app keeps one chat list.

A new account's .claude.json starts with a few keys of the main one: the user-scope MCP servers (the user wants
Playwright on every account), the onboarding flags (no theme picker on the first chat) and the folders the user
already trusted. The values stay on the VM; the app gets none of them.

Login: `claude auth login [--email]` runs as a child of the agent with pipes. It prints the sign-in link and waits for
the code the sign-in page shows; the app opens the link in a window of its own and hands the code back. The code is
single-use and bound to this process (PKCE: only it holds the verifier), and the tokens stay with Claude Code. Status
comes from `claude auth status --json` (email, plan, login expiry), never from the credentials file.

The registry (~/.local/state/claudespace/accounts.json) holds names, the e-mail the login was started with and the
current account: the one the agent starts new chats with when the caller names none (the PC, the phone).
"""
import datetime
import json
import os
import re
import shutil
import signal
import subprocess
import threading
import time

from . import paths
from .paths import safe_open

MAIN = 'main'
ID_RE = re.compile(r'^[a-z0-9][a-z0-9-]{0,23}$')
EMAIL_RE = re.compile(r'^[^\s@<>"]{1,64}@[^\s@<>"]{1,190}$')
WORD_RE = re.compile(r'^[A-Za-z0-9_.-]{1,40}$')
CODE_RE = re.compile(r'^[A-Za-z0-9._~-]{8,1024}(#[A-Za-z0-9._~-]{8,1024})?$')
URL_RE = re.compile(r'https://(?:claude\.ai|claude\.com)/[^\s\x00-\x1f]{1,2000}')
# tests (the e2e serves its own sign-in page): a link on this machine, only with CLAUDESPACE_LOGIN_TEST=1
TEST_URL_RE = re.compile(r'(?:https://(?:claude\.ai|claude\.com)|http://127\.0\.0\.1:[0-9]{1,5})/[^\s\x00-\x1f]{1,2000}')
ANSI_RE = re.compile(r'\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)')
NAME_MAX = 40
# shared with the main account (symlinks into ~/.claude); missing ones are skipped
SHARED = ('projects', 'sessions', 'session-env', 'CLAUDE.md', 'settings.json', 'hooks', 'skills', 'plugins', 'agents',
          'commands', 'output-styles', 'sounds', 'images', 'history.jsonl', 'file-history', 'paste-cache')
SEED_KEYS = ('mcpServers', 'hasCompletedOnboarding', 'lastOnboardingVersion', 'autoUpdates',
             'autoUpdatesProtectedForNative', 'installMethod')
MAX_TRUSTED = 2000
STATUS_TTL = 300
STATUS_TIMEOUT = 20
LOGIN_URL_WAIT = 25
LOGIN_CODE_WAIT = 60
LOGIN_TTL = 15 * 60
MAIN_CONFIG_MAX = 32 * 1024 * 1024


class AccountError(Exception):
    def __init__(self, code, message, data=None):
        super().__init__(message)
        self.code, self.message, self.data = code, message, data


_lock = threading.RLock()
_status = {}        # id -> (time, status dict)
_logins = {}        # id -> Login


# ------------------------------------------------------------------ places
def root():
    return os.path.join(paths.P.home, '.claude-accounts')


def registry_path():
    return os.path.join(paths.P.state, 'accounts.json')


def account_dir(aid):
    return paths.P.claude_dir if aid == MAIN else os.path.join(root(), aid)


def main_config_path():
    return os.path.join(paths.P.home, '.claude.json')


def valid_id(aid):
    return isinstance(aid, str) and (aid == MAIN or bool(ID_RE.match(aid)))


def clean_name(name):
    if not isinstance(name, str):
        return None
    s = ' '.join(name.split())
    if not s or len(s) > NAME_MAX or any(ord(ch) < 32 or ord(ch) == 127 for ch in s):
        return None
    return s


def clean_email(email):
    if email is None or email == '':
        return None
    if not isinstance(email, str) or not EMAIL_RE.match(email.strip()):
        raise AccountError('bad_request', 'неверный адрес почты')
    return email.strip()


# ------------------------------------------------------------------ registry
def load_registry():
    """-> {'current': id, 'mainName': str|None, 'accounts': {id: {name, email, created}}}; broken file = empty."""
    try:
        with safe_open(registry_path()) as f:
            d = json.load(f)
    except (OSError, ValueError):
        d = None
    reg = {'current': MAIN, 'mainName': None, 'accounts': {}}
    if not isinstance(d, dict):
        return reg
    for aid, a in (d.get('accounts') or {}).items() if isinstance(d.get('accounts'), dict) else ():
        if valid_id(aid) and aid != MAIN and isinstance(a, dict):
            email = a.get('email') if isinstance(a.get('email'), str) and EMAIL_RE.match(a['email']) else None
            created = a.get('created') if isinstance(a.get('created'), int) else None
            reg['accounts'][aid] = {'name': clean_name(a.get('name')) or aid, 'email': email, 'created': created}
    reg['mainName'] = clean_name(d.get('mainName'))
    cur = d.get('current')
    reg['current'] = cur if valid_id(cur) else MAIN
    return reg


def save_registry(reg):
    paths.atomic_write_json(registry_path(), reg)


def _adopted():
    """Account folders made by hand (~/.claude-accounts/<id> with a .claude.json): listed under their folder name."""
    out = []
    try:
        entries = sorted(os.scandir(root()), key=lambda e: e.name)
    except OSError:
        return out
    for e in entries:
        if ID_RE.match(e.name) and e.name != MAIN and e.is_dir(follow_symlinks=False) \
                and os.path.isfile(os.path.join(e.path, '.claude.json')):
            out.append(e.name)
    return out


def _exists(aid):
    if aid == MAIN:
        return True
    d = account_dir(aid)
    return os.path.isdir(d) and not os.path.islink(d)


def known(reg=None):
    """-> [(id, name, email)] that exist on disk: the main account first, then registered ones, then adopted."""
    reg = reg or load_registry()
    out = [(MAIN, reg['mainName'], None)]
    seen = {MAIN}
    for aid, a in sorted(reg['accounts'].items(), key=lambda kv: (kv[1].get('created') or 0, kv[0])):
        if aid not in seen and _exists(aid):
            out.append((aid, a['name'], a['email']))
            seen.add(aid)
    for aid in _adopted():
        if aid not in seen:
            out.append((aid, aid, None))
            seen.add(aid)
    return out


def exists(aid):
    return valid_id(aid) and any(k[0] == aid for k in known())


def current():
    """The account new chats start with when the caller names none; the main one if the chosen one is gone."""
    reg = load_registry()
    cur = reg['current']
    return cur if cur == MAIN or any(k[0] == cur for k in known(reg)) else MAIN


# ------------------------------------------------------------------ claude
def claude_bin():
    return shutil.which('claude')


def claude_env(aid):
    """A small environment for `claude auth …`: no CLAUDECODE or tokens of the agent's own environment."""
    env = {'HOME': paths.P.home, 'PATH': os.environ.get('PATH') or '/usr/bin:/bin',
           'LANG': os.environ.get('LANG') or 'C.UTF-8', 'TERM': 'dumb', 'NO_COLOR': '1',
           'BROWSER': shutil.which('true') or '/bin/true'}
    for k in ('USER', 'LOGNAME', 'XDG_RUNTIME_DIR'):
        if os.environ.get(k):
            env[k] = os.environ[k]
    if aid != MAIN:
        env['CLAUDE_CONFIG_DIR'] = account_dir(aid)
    return env


def _iso_ms(v):
    if not isinstance(v, str) or len(v) > 40:
        return None
    try:
        dt = datetime.datetime.fromisoformat(v.replace('Z', '+00:00'))
    except ValueError:
        return None
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=datetime.timezone.utc)
    return int(dt.timestamp() * 1000)


def parse_status(out):
    """`claude auth status --json` -> {loggedIn, email, plan, loginExpiresAt}; only these fields leave here."""
    try:
        d = json.loads(out)
    except ValueError:
        return None
    if not isinstance(d, dict):
        return None
    word = lambda v: v if isinstance(v, str) and WORD_RE.match(v) else None    # noqa: E731
    email = d.get('email') if isinstance(d.get('email'), str) and EMAIL_RE.match(d['email']) else None
    return {'loggedIn': d.get('loggedIn') is True, 'email': email,
            'plan': word(d.get('subscriptionType')) or word(d.get('planTier')),
            'loginExpiresAt': _iso_ms(d.get('loginExpiresAt'))}


def run_status(aid):
    exe = claude_bin()
    if not exe:
        return {'loggedIn': False, 'email': None, 'plan': None, 'loginExpiresAt': None, 'error': 'no_claude'}
    try:
        r = subprocess.run([exe, 'auth', 'status', '--json'], capture_output=True, text=True, env=claude_env(aid),
                           cwd=paths.P.home, timeout=STATUS_TIMEOUT, stdin=subprocess.DEVNULL)
    except (OSError, subprocess.SubprocessError):
        return {'loggedIn': False, 'email': None, 'plan': None, 'loginExpiresAt': None, 'error': 'status'}
    st = parse_status(r.stdout or '')
    if st is None:
        return {'loggedIn': False, 'email': None, 'plan': None, 'loginExpiresAt': None, 'error': 'status'}
    return st


def status(aid, max_age=STATUS_TTL, run=run_status):
    with _lock:
        c = _status.get(aid)
    if c and 0 <= time.time() - c[0] < max_age:
        return c[1]
    st = run(aid)
    with _lock:
        _status[aid] = (time.time(), st)
    return st


def forget_status(aid=None):
    with _lock:
        if aid is None:
            _status.clear()
        else:
            _status.pop(aid, None)


# ------------------------------------------------------------------ list
def model(aid, name, email, cur, st):
    return {'id': aid, 'name': name or ('Основной' if aid == MAIN else aid), 'main': aid == MAIN,
            'current': aid == cur, 'dir': account_dir(aid), 'email': st.get('email') or email,
            'plan': st.get('plan'), 'loggedIn': st.get('loggedIn') is True,
            'loginExpiresAt': st.get('loginExpiresAt'), 'statusError': st.get('error'),
            'loginPending': login_pending(aid)}


def list_all(max_age=STATUS_TTL, run=run_status):
    reg = load_registry()
    ks = known(reg)
    cur = reg['current'] if any(k[0] == reg['current'] for k in ks) else MAIN
    return {'accounts': [model(aid, name, email, cur, status(aid, max_age, run)) for aid, name, email in ks],
            'current': cur}


def one(aid, max_age=STATUS_TTL, run=run_status):
    for a in list_all(max_age, run)['accounts']:
        if a['id'] == aid:
            return a
    raise AccountError('not_found', 'аккаунт не найден', {'account': aid})


# ------------------------------------------------------------------ create / remove / current
def _slug(name, email, taken):
    base = re.sub(r'[^a-z0-9]+', '-', (name or '').lower()).strip('-')[:20]
    if not base and email:
        base = re.sub(r'[^a-z0-9]+', '-', email.split('@')[0].lower()).strip('-')[:20]
    base = base or 'account'
    if not base[0].isalnum():
        base = 'a' + base
    aid, i = base, 2
    while aid in taken or aid == MAIN or os.path.lexists(os.path.join(root(), aid)):
        aid = f'{base}-{i}'[:24]
        i += 1
    return aid


def _seed():
    """The keys a new account takes over from ~/.claude.json (see the module docstring)."""
    p = main_config_path()
    try:
        if os.path.getsize(p) > MAIN_CONFIG_MAX:
            return {}
        with safe_open(p) as f:
            d = json.load(f)
    except (OSError, ValueError):
        return {}
    if not isinstance(d, dict):
        return {}
    seed = {k: d[k] for k in SEED_KEYS if k in d}
    trusted = {}
    projs = d.get('projects')
    if isinstance(projs, dict):
        for path, v in projs.items():
            if isinstance(path, str) and isinstance(v, dict) and v.get('hasTrustDialogAccepted') is True:
                trusted[path] = {'hasTrustDialogAccepted': True}
                if len(trusted) >= MAX_TRUSTED:
                    break
    if trusted:
        seed['projects'] = trusted
    return seed


def _mkdir_private(path):
    try:
        os.mkdir(path, 0o700)
    except FileExistsError:
        if os.path.islink(path) or not os.path.isdir(path):
            raise AccountError('internal', f'{paths.short_path(path)} не папка')
        return False
    os.chmod(path, 0o700)
    return True


def create(name, email=None):
    """A new account folder (links + seeded .claude.json) and its registry entry. No login yet."""
    nm = clean_name(name)
    if not nm:
        raise AccountError('bad_request', f'имя аккаунта: от 1 до {NAME_MAX} символов')
    em = clean_email(email)
    with _lock:
        reg = load_registry()
        ks = known(reg)
        if any((k[1] or '').lower() == nm.lower() for k in ks if k[0] != MAIN) \
                or (nm.lower() == (reg['mainName'] or 'основной').lower()):
            raise AccountError('exists', f'аккаунт «{nm}» уже есть')
        aid = _slug(nm, em, {k[0] for k in ks} | set(reg['accounts']))
        _mkdir_private(root())
        d = account_dir(aid)
        if not _mkdir_private(d):
            raise AccountError('exists', f'папка {paths.short_path(d)} уже есть')
        try:
            for item in SHARED:
                src = os.path.join(paths.P.claude_dir, item)
                if os.path.lexists(src):
                    os.symlink(src, os.path.join(d, item))
            fd = os.open(os.path.join(d, '.claude.json'), os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
            with os.fdopen(fd, 'w', encoding='utf-8') as f:
                json.dump(_seed(), f, ensure_ascii=False)
        except OSError as e:
            _rmtree_account(aid)
            raise AccountError('internal', f'не удалось создать папку аккаунта: {e}')
        reg['accounts'][aid] = {'name': nm, 'email': em, 'created': int(time.time() * 1000)}
        save_registry(reg)
    return aid


def _account_folder(aid):
    d = account_dir(aid)
    if aid == MAIN or not ID_RE.match(aid) or os.path.islink(d):
        raise AccountError('not_allowed', 'эту папку удалить нельзя')
    rd = os.path.realpath(d)
    if os.path.dirname(rd) != os.path.realpath(root()):
        raise AccountError('not_allowed', 'папка аккаунта вне ~/.claude-accounts')
    return rd


def _unlink_shared(aid):
    """Drop the account's links into ~/.claude first, so nothing run on it later can reach the shared files."""
    rd = _account_folder(aid)
    try:
        entries = list(os.scandir(rd))
    except OSError:
        return
    for e in entries:
        if e.is_symlink():
            os.unlink(e.path)


def _rmtree_account(aid):
    """Delete an account folder without following its links: the shared files in ~/.claude stay."""
    rd = _account_folder(aid)
    if os.path.isdir(rd):
        shutil.rmtree(rd)


def remove(aid, in_use=()):
    """Log out, delete the folder (links only, never their targets) and the registry entry. Not the main account,
    not one a tmux session runs on (in_use: account ids of open sessions)."""
    if aid == MAIN:
        raise AccountError('not_allowed', 'основной аккаунт удалить нельзя')
    if not exists(aid):
        raise AccountError('not_found', 'аккаунт не найден', {'account': aid})
    if aid in in_use:
        raise AccountError('busy', 'на этом аккаунте запущены чаты: завершите их и удалите аккаунт снова')
    cancel_login(aid)
    _unlink_shared(aid)
    exe = claude_bin()
    if exe:
        try:
            subprocess.run([exe, 'auth', 'logout'], capture_output=True, env=claude_env(aid), cwd=paths.P.home,
                           timeout=STATUS_TIMEOUT, stdin=subprocess.DEVNULL)
        except (OSError, subprocess.SubprocessError):
            pass
    with _lock:
        _rmtree_account(aid)
        reg = load_registry()
        reg['accounts'].pop(aid, None)
        if reg['current'] == aid:
            reg['current'] = MAIN
        save_registry(reg)
    forget_status(aid)


def set_current(aid):
    if not exists(aid):
        raise AccountError('not_found', 'аккаунт не найден', {'account': aid})
    with _lock:
        reg = load_registry()
        reg['current'] = aid
        save_registry(reg)
    return aid


def remember(aid, name=None):
    """Register an adopted folder under a name (renaming an account)."""
    nm = clean_name(name)
    if not nm:
        raise AccountError('bad_request', f'имя аккаунта: от 1 до {NAME_MAX} символов')
    if not exists(aid):
        raise AccountError('not_found', 'аккаунт не найден', {'account': aid})
    with _lock:
        reg = load_registry()
        if aid == MAIN:
            reg['mainName'] = nm
        else:
            a = reg['accounts'].get(aid) or {'email': None, 'created': int(time.time() * 1000)}
            a['name'] = nm
            reg['accounts'][aid] = a
        save_registry(reg)


# ------------------------------------------------------------------ login
class Login:
    """One `claude auth login` child: collects its output, finds the sign-in link, takes the code."""

    def __init__(self, aid, proc):
        self.aid, self.proc, self.started = aid, proc, time.time()
        self.out, self.err = [], []
        self.url = None
        self.found = threading.Event()
        self.threads = [threading.Thread(target=self._read, args=(proc.stdout, self.out, True), daemon=True),
                        threading.Thread(target=self._read, args=(proc.stderr, self.err, False), daemon=True)]
        for t in self.threads:
            t.start()

    def _read(self, f, sink, look):
        buf = ''
        while True:
            try:
                chunk = os.read(f.fileno(), 4096)
            except (OSError, ValueError):
                chunk = b''
            if not chunk:
                break
            text = ANSI_RE.sub('', chunk.decode('utf-8', 'replace'))
            sink.append(text)
            if look and self.url is None:
                buf = (buf + text)[-8192:]
                m = url_re().search(buf)
                if m and (m.end() < len(buf)):      # the whole link: something follows it
                    self.url = m.group(0)
                    self.found.set()
        self.found.set()

    def alive(self):
        return self.proc.poll() is None

    def stop(self):
        if self.alive():
            try:
                os.killpg(self.proc.pid, signal.SIGTERM)
            except OSError:
                pass
            try:
                self.proc.wait(timeout=3)
            except subprocess.TimeoutExpired:
                try:
                    os.killpg(self.proc.pid, signal.SIGKILL)
                except OSError:
                    pass
        for f in (self.proc.stdin, self.proc.stdout, self.proc.stderr):
            try:
                if f:
                    f.close()
            except OSError:
                pass

    def message(self):
        """Claude Code's last words on stderr (or stdout), one line, for the app to show under its own text."""
        text = ''.join(self.err).strip() or ''.join(self.out).strip()
        lines = [ln.strip() for ln in text.splitlines() if ln.strip()]
        msg = lines[-1] if lines else ''
        return url_re().sub('…', msg)[:300]


def url_re():
    return TEST_URL_RE if os.environ.get('CLAUDESPACE_LOGIN_TEST') == '1' else URL_RE


def login_pending(aid):
    with _lock:
        lg = _logins.get(aid)
    return bool(lg and lg.alive())


def start_login(aid, email=None, wait=LOGIN_URL_WAIT):
    """-> sign-in link. Starts `claude auth login` for the account (an earlier one of it is stopped)."""
    if not exists(aid):
        raise AccountError('not_found', 'аккаунт не найден', {'account': aid})
    em = clean_email(email)
    if em is None and aid != MAIN:
        em = load_registry()['accounts'].get(aid, {}).get('email')
    exe = claude_bin()
    if not exe:
        raise AccountError('no_claude', 'Claude Code не найден на VM')
    cancel_login(aid)
    cmd = [exe, 'auth', 'login'] + (['--email', em] if em else [])
    try:
        proc = subprocess.Popen(cmd, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                                env=claude_env(aid), cwd=paths.P.home, start_new_session=True)
    except OSError as e:
        raise AccountError('internal', f'не удалось запустить вход: {e}')
    lg = Login(aid, proc)
    with _lock:
        _logins[aid] = lg
    lg.found.wait(wait)
    if lg.url:
        return lg.url
    msg = lg.message()
    lg.stop()
    with _lock:
        if _logins.get(aid) is lg:
            _logins.pop(aid)
    raise AccountError('login_failed', 'Claude Code не выдал ссылку для входа', {'detail': msg} if msg else None)


def submit_code(aid, code, wait=LOGIN_CODE_WAIT):
    """Pass the code from the sign-in page to the waiting `claude auth login`; -> True when it logged in."""
    if not isinstance(code, str) or not CODE_RE.match(code.strip()):
        raise AccountError('bad_request', 'это не похоже на код со страницы входа')
    with _lock:
        lg = _logins.get(aid)
    if not lg or not lg.alive():
        raise AccountError('not_found', 'вход не начат или уже закрыт: начните заново', {'account': aid})
    try:
        lg.proc.stdin.write((code.strip() + '\n').encode())
        lg.proc.stdin.flush()
        lg.proc.stdin.close()
    except (OSError, ValueError):
        pass
    try:
        rc = lg.proc.wait(timeout=wait)
    except subprocess.TimeoutExpired:
        rc = None
    for t in lg.threads:
        t.join(timeout=2)
    msg = lg.message()
    lg.stop()
    with _lock:
        if _logins.get(aid) is lg:
            _logins.pop(aid)
    forget_status(aid)
    if rc != 0:
        raise AccountError('login_failed', 'Claude Code не принял код' if rc is not None
                           else 'Claude Code не ответил на код за %d с' % wait, {'detail': msg} if msg else None)
    return True


def cancel_login(aid):
    with _lock:
        lg = _logins.pop(aid, None)
    if lg:
        lg.stop()
    return lg is not None


def expire_logins(ttl=LOGIN_TTL):
    """Stop logins nobody finished (the agent's poll calls this)."""
    now = time.time()
    with _lock:
        old = [aid for aid, lg in _logins.items() if now - lg.started > ttl or not lg.alive()]
    for aid in old:
        cancel_login(aid)
    return old


def shutdown():
    with _lock:
        ids = list(_logins)
    for aid in ids:
        cancel_login(aid)
