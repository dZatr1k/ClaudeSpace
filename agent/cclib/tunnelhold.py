"""Who holds the reverse tunnel port (BACKLOG 20).

When the PC changes network or wakes up, the app reconnects at once, but sshd keeps the old connection (and its
remote forward on 127.0.0.1:2222) until its own timeouts fire: minutes, and with data stuck in the send queue much
longer. Until then the new connection cannot bind the port, and `win`/winfs hang on the dead tunnel.

So the agent of the connection that got the forward records its SSH session process (pc_tunnel_held), and the agent
of a later connection of the same app installation (same client id) may close that session if the port does not
answer (pc_tunnel_reclaim). One installation keeps one connection, so its earlier session on the VM is abandoned.

Only a process that is, right now, the recorded one (same pid and start time), belongs to this user and looks like an
sshd session ("sshd: user@…" / "sshd-session: user@…") is ever signalled. The app never passes a pid.
"""
import json
import os
import re
import signal
import socket
import time

from . import netstat
from .appsock import AppSocketError, ensure_private_dir, run_dir  # noqa: F401

SESSION_RE = re.compile(r'^(sshd|sshd-session): [^\s@\[\]]+@\S')
CLIENT_RE = re.compile(r'^[A-Za-z0-9_-]{1,64}$')
MAX_UP = 6            # agent -> (shell) -> sshd session: a few hops at most
BANNER_TIMEOUT = 4.0
FREE_WAIT = 5.0


def record_path(port):
    return os.path.join(run_dir(), f'tunnel-{int(port)}.json')


def _stat(pid):
    """-> (ppid, starttime) from /proc/<pid>/stat, or None."""
    try:
        with open(f'/proc/{pid}/stat', 'rb') as f:
            s = f.read()
        rest = s[s.rindex(b')') + 2:].split()
        return int(rest[1]), int(rest[19])
    except (OSError, ValueError, IndexError):
        return None


def _uid(pid):
    """Real uid from /proc/<pid>/status: /proc/<pid> of a non-dumpable process (sshd) is owned by root."""
    try:
        with open(f'/proc/{pid}/status', encoding='ascii', errors='replace') as f:
            for ln in f:
                if ln.startswith('Uid:'):
                    return int(ln.split()[1])
    except (OSError, ValueError, IndexError):
        pass
    return None


def _argv0(pid):
    try:
        with open(f'/proc/{pid}/cmdline', 'rb') as f:
            return f.read().split(b'\0', 1)[0].decode('utf-8', 'replace')
    except OSError:
        return ''


def is_session(pid, uid=None):
    uid = os.getuid() if uid is None else uid
    return pid > 1 and _uid(pid) == uid and bool(SESSION_RE.match(_argv0(pid)))


def session_pid(start=None):
    """The sshd session process this agent runs under (the nearest ancestor that is one), or None (local mode)."""
    pid = os.getppid() if start is None else start
    for _ in range(MAX_UP):
        if pid <= 1:
            return None
        if is_session(pid):
            return pid
        st = _stat(pid)
        if not st:
            return None
        pid = st[0]
    return None


def held(port, client):
    """Our connection got the forward: remember its session. -> {'recorded': bool}"""
    pid = session_pid()
    st = _stat(pid) if pid else None
    if not st:
        return {'recorded': False}
    d = run_dir()
    ensure_private_dir(d)
    path = record_path(port)
    tmp = f'{path}.{os.getpid()}.tmp'
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, 'w', encoding='utf-8') as f:
        json.dump({'pid': pid, 'start': st[1], 'client': client, 'port': int(port)}, f)
    os.replace(tmp, path)
    return {'recorded': True}


def _load(port):
    try:
        with open(record_path(port), encoding='utf-8') as f:
            r = json.load(f)
    except (OSError, ValueError):
        return None
    ok = (isinstance(r, dict) and isinstance(r.get('pid'), int) and isinstance(r.get('start'), int)
          and isinstance(r.get('client'), str) and r.get('port') == int(port))
    return r if ok else None


def banner(port, timeout=BANNER_TIMEOUT):
    try:
        with socket.create_connection(('127.0.0.1', port), timeout=timeout) as s:
            s.settimeout(timeout)
            return s.recv(4) == b'SSH-'
    except OSError:
        return False


def reclaim(port, client, own=None, free_wait=FREE_WAIT):
    """The port is taken and does not answer: if the holder on record is an earlier session of this same app,
    close it. -> {'closed': bool, 'freed': bool, 'reason': free|answers|not_ours|closed}"""
    if not netstat.is_listening(port):
        return {'closed': False, 'freed': True, 'reason': 'free'}
    if banner(port):
        return {'closed': False, 'freed': False, 'reason': 'answers'}
    r = _load(port)
    own = session_pid() if own is None else own
    if not r or r['client'] != client or r['pid'] == own or not is_session(r['pid']):
        return {'closed': False, 'freed': False, 'reason': 'not_ours'}
    st = _stat(r['pid'])
    if not st or st[1] != r['start']:          # the pid was reused by another session
        return {'closed': False, 'freed': False, 'reason': 'not_ours'}
    try:
        os.kill(r['pid'], signal.SIGTERM)
    except OSError:
        return {'closed': False, 'freed': False, 'reason': 'not_ours'}
    try:
        os.unlink(record_path(port))
    except OSError:
        pass
    end = time.monotonic() + free_wait
    freed = False
    while time.monotonic() < end:
        if not netstat.is_listening(port):
            freed = True
            break
        time.sleep(0.1)
    return {'closed': True, 'freed': freed, 'reason': 'closed', 'pid': r['pid']}
