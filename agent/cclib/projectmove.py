"""Rename or move a project folder on disk (BACKLOG 22), together with what Claude Code keeps by its path.

Claude Code files a project's chats and auto-memory under ~/.claude/projects/<encode_dir(path)>/, and every
transcript line carries the "cwd" it ran in; .claude.json of each account keeps trust, per-project MCP servers and
allowed tools under projects[<path>] and repo folders in githubRepoPaths. A plain `mv` leaves all of that behind:
`claude --resume` in the new folder sees no chats and the app files them under a folder that no longer exists.

move() renames the folder, then moves the chats (archived ones too) with their memory and rewrites "cwd" inside
them, re-keys .claude.json of every account, the created-projects list and git worktree links. Everything under the
folder moves with it: nested projects and task worktrees (.claude/worktrees) get the same treatment.

Refused while anything runs in the folder (busy()): a running Claude keeps writing its chat under the old path.
"""
import json
import os
import re
import subprocess

from . import accounts, chats, groups, paths, projects, tmux, usage
from .paths import safe_open


class MoveError(ValueError):
    def __init__(self, code, message, data=None):
        super().__init__(code, message)
        self.code, self.message, self.data = code, message, data


def under(p, root):
    return p == root or p.startswith(root + '/')


def swap(p, old, new):
    return new + p[len(old):] if isinstance(p, str) and under(p, old) else p


# ------------------------------------------------------------------ paths
def _app_dirs():
    """Folders of the home that are not projects: Claude Code's own and the app's state."""
    h = paths.P.home
    return (paths.P.claude_dir, accounts.root(), os.path.join(h, '.local'), os.path.join(h, '.config'),
            os.path.join(h, '.cache'), paths.P.ssh_dir)


def check_source(src):
    """-> realpath of an existing project folder that may be moved. Raises MoveError."""
    rs = projects.resolve_existing_dir(src)
    if not rs:
        raise MoveError('not_found', f'папки нет: {src}' if isinstance(src, str) else 'нет пути')
    P = paths.P
    if rs == P.home:
        raise MoveError('not_allowed', 'Домашнюю папку перенести нельзя.')
    if rs == P.projects_root:
        raise MoveError('not_allowed', 'Папку со всеми проектами перенести нельзя, только отдельный проект.')
    if projects.WORKTREE_RE.match(rs) or '/.claude/worktrees/' in rs:
        raise MoveError('not_allowed', 'Это рабочая копия задачи (worktree): её переносит git, а не приложение.')
    if any(under(rs, d) for d in _app_dirs()):
        raise MoveError('not_allowed', f'{paths.short_path(rs)}: это служебная папка, а не проект.')
    return rs


def check_target(dst, rs):
    """-> realpath where rs may go: inside the home, not existing, not inside rs. Raises MoveError."""
    if not isinstance(dst, str) or not dst.strip() or '\0' in dst:
        raise MoveError('bad_request', 'пустой путь')
    s = dst.strip()
    if len(s) > 1:
        s = s.rstrip('/')
    rd = os.path.realpath(projects.expand_home(s))
    home = paths.P.home
    if not paths.within_home(rd) or rd == home or paths.is_denied(rd):
        name = os.path.basename(rs)
        raise MoveError('not_allowed', f'Перенести можно только внутри домашней папки {home}. '
                                       f'Например: {home}/projects/{name}')
    if any(under(rd, d) for d in _app_dirs()):
        raise MoveError('not_allowed', f'В {paths.short_path(rd)} проект перенести нельзя: это служебная папка.')
    if rd == rs:
        raise MoveError('bad_request', 'Путь не изменился.')
    if under(rd, rs):
        raise MoveError('bad_request', 'Нельзя перенести папку внутрь неё самой.')
    if os.path.lexists(rd):
        raise MoveError('exists', f'Уже существует: {paths.short_path(rd)}')
    parent = os.path.dirname(rd)
    while not os.path.lexists(parent):
        parent = os.path.dirname(parent)
    if not os.path.isdir(parent):
        raise MoveError('bad_request', f'{paths.short_path(parent)} не папка.')
    return rd


# ------------------------------------------------------------------ what runs in the folder
def _proc_table():
    """-> {pid: (ppid, comm, cwd or None)} for the processes of this user; {} without /proc."""
    out, uid, me = {}, os.getuid(), os.getpid()
    try:
        names = os.listdir('/proc')
    except OSError:
        return out
    for n in names:
        if not n.isdigit() or int(n) == me:
            continue
        base = '/proc/' + n
        try:
            if os.stat(base).st_uid != uid:
                continue
            with open(base + '/stat', 'rb') as f:
                st = f.read().decode('utf-8', 'replace')
            comm = st[st.index('(') + 1:st.rindex(')')]
            ppid = int(st[st.rindex(')') + 2:].split()[1])
        except (OSError, ValueError, IndexError):
            continue
        try:
            cwd = os.readlink(base + '/cwd')
        except OSError:
            cwd = None
        out[int(n)] = (ppid, comm, cwd)
    return out


def _panes():
    """-> [(session, pane pid, pane current path)] of the app's tmux server."""
    res = []
    for line in tmux.run(['list-panes', '-a', '-F', '#{session_name}\t#{pane_pid}\t#{pane_current_path}']).splitlines():
        f = line.split('\t')
        if len(f) == 3:
            try:
                res.append((f[0], int(f[1]), f[2]))
            except ValueError:
                pass
    return res


def busy(rs, procs=None, panes=None, claude=None):
    """What runs inside rs: [{kind: 'tmux'|'process', name, pid?}], tmux sessions first.
    A process started from a tmux pane counts as that session. procs/panes/claude: for tests
    (_proc_table(), _panes(), sessions.live())."""
    procs = _proc_table() if procs is None else procs
    panes = _panes() if panes is None else panes
    pane_of = {pid: s for s, pid, _ in panes}
    sess, other = [], []

    def add_sess(name):
        if name not in sess:
            sess.append(name)

    for s, _, cwd in panes:
        if cwd and under(cwd, rs):
            add_sess(s)
    for pid, (_, comm, cwd) in sorted(procs.items()):
        if not cwd or not under(cwd, rs):
            continue
        p, seen = pid, set()
        while p and p not in pane_of and p in procs and p not in seen:
            seen.add(p)
            p = procs[p][0]
        if p in pane_of:
            add_sess(pane_of[p])
        else:
            other.append({'kind': 'process', 'name': comm, 'pid': pid})
    if claude is None:
        from . import sessions
        claude = sessions.live()
    for c in claude:     # without /proc (or another tmux server): Claude's own session files
        if c.get('cwd') and under(c['cwd'], rs) and not any(o.get('pid') == c.get('pid') for o in other) \
                and not (c.get('pid') in procs):
            other.append({'kind': 'process', 'name': 'claude', 'pid': c.get('pid')})
    return [{'kind': 'tmux', 'name': s} for s in sess] + other


# ------------------------------------------------------------------ chats
def _cwd_re(old):
    esc = json.dumps(old, ensure_ascii=False)[1:-1].encode('utf-8')
    return re.compile(rb'("cwd"\s*:\s*")' + re.escape(esc) + rb'(?=["/])')


def rewrite_transcript(src, dst, old, new):
    """Copy src to dst with every "cwd" under old pointing under new, then remove src. Other bytes and the mtime are
    kept (the app sorts chats by it). -> number of rewritten values."""
    pat = _cwd_re(old)
    rep = json.dumps(new, ensure_ascii=False)[1:-1].encode('utf-8')
    st = os.stat(src)
    tmp = f'{dst}.{os.getpid()}.tmp'
    n = 0
    try:
        with safe_open(src, 'rb') as fi, open(tmp, 'wb') as fo:
            for line in fi:
                if b'"cwd"' in line:
                    line, k = pat.subn(lambda m: m.group(1) + rep, line)
                    n += k
                fo.write(line)
        os.chmod(tmp, st.st_mode & 0o7777)
        os.utime(tmp, (st.st_atime, st.st_mtime))
        os.replace(tmp, dst)
    except BaseException:
        try:
            os.unlink(tmp)
        except OSError:
            pass
        raise
    os.unlink(src)
    return n


def _merge_into(src, dst):
    """Move the entries of folder src into dst; an entry dst already has stays in src. -> entries left behind."""
    left = 0
    os.makedirs(dst, exist_ok=True)
    for e in os.listdir(src):
        sp, dp = os.path.join(src, e), os.path.join(dst, e)
        if not os.path.lexists(dp):
            os.rename(sp, dp)
        elif os.path.isdir(sp) and not os.path.islink(sp) and os.path.isdir(dp):
            left += _merge_into(sp, dp)
        else:
            left += 1
    if not left:
        try:
            os.rmdir(src)
        except OSError:
            pass
    return left


def move_chats(rs, rd):
    """Chats (active and archived) whose folder is rs or lies inside it, with their memory. -> (moved, warnings)."""
    moved, warnings, old_dirs = 0, [], set()
    for c in chats.load_index():
        cwd = c.get('cwd')
        if not cwd or not under(cwd, rs):
            continue
        src = c['path']
        src_dir = os.path.dirname(src)
        root = os.path.dirname(src_dir)
        new_cwd = swap(cwd, rs, rd)
        dst_dir = os.path.join(root, chats.encode_dir(new_cwd))
        dst = os.path.join(dst_dir, os.path.basename(src))
        old_dirs.add((src_dir, dst_dir))
        old_dirs.add((os.path.join(root, chats.encode_dir(cwd)), dst_dir))
        if os.path.lexists(dst):
            warnings.append(f'чат {c["sid"]} уже есть в новой папке, остался на старом месте')
            continue
        try:
            os.makedirs(dst_dir, exist_ok=True)
            rewrite_transcript(src, dst, rs, rd)
            sub = os.path.join(src_dir, c['sid'])         # subagent logs, tool results
            if os.path.isdir(sub) and not os.path.lexists(os.path.join(dst_dir, c['sid'])):
                os.rename(sub, os.path.join(dst_dir, c['sid']))
            chats.relocate(src, dst, new_cwd)
            moved += 1
        except OSError as e:
            warnings.append(f'чат {c["sid"]} не перенесён: {e.strerror or e}')
    P = paths.P
    for root in (os.path.join(P.claude_dir, 'projects'), P.archive_dir):
        old = os.path.join(root, chats.encode_dir(rs))
        old_dirs.add((old, os.path.join(root, chats.encode_dir(rd))))
    for src_dir, dst_dir in sorted(old_dirs):
        if src_dir == dst_dir or not os.path.isdir(src_dir):
            continue
        try:
            if any(n.endswith('.jsonl') for n in os.listdir(src_dir)):
                continue     # another folder's chats share the encoded name (encode_dir is lossy): keep it there
            if _merge_into(src_dir, dst_dir):
                warnings.append(f'часть файлов осталась в {paths.short_path(src_dir)}')
        except OSError as e:
            warnings.append(f'{paths.short_path(src_dir)}: {e.strerror or e}')
    usage.move_folders({os.path.basename(s): os.path.basename(d) for s, d in old_dirs
                        if s != d and not os.path.isdir(s)})
    return moved, warnings


# ------------------------------------------------------------------ .claude.json, created list
def config_files():
    """.claude.json of every account (the main one in the home, the others in their folders)."""
    out = [accounts.main_config_path()]
    for aid, _, _ in accounts.known():
        if aid != accounts.MAIN:
            out.append(os.path.join(accounts.account_dir(aid), '.claude.json'))
    return [p for p in out if os.path.isfile(p)]


def rekey_config(data, rs, rd):
    """projects{} keys and githubRepoPaths{} lists under rs -> under rd. -> changed?"""
    changed = False
    pr = data.get('projects')
    if isinstance(pr, dict) and any(under(k, rs) for k in pr):
        moved = {swap(k, rs, rd): v for k, v in pr.items() if under(k, rs)}
        data['projects'] = {**{k: v for k, v in pr.items() if not under(k, rs) and k not in moved}, **moved}
        changed = True
    gh = data.get('githubRepoPaths')
    if isinstance(gh, dict):
        for repo, lst in gh.items():
            if isinstance(lst, list) and any(isinstance(p, str) and under(p.rstrip('/'), rs) for p in lst):
                new = []
                for p in lst:
                    q = swap(p.rstrip('/'), rs, rd) + ('/' if isinstance(p, str) and p.endswith('/') else '') \
                        if isinstance(p, str) and under(p.rstrip('/'), rs) else p
                    if q not in new:
                        new.append(q)
                gh[repo] = new
                changed = True
    return changed


def update_config(path, rs, rd):
    """Re-key one .claude.json. Read, change and replace at once: Claude Code rewrites this file often."""
    with safe_open(path) as f:
        text = f.read()
    data = json.loads(text)
    if not isinstance(data, dict) or not rekey_config(data, rs, rd):
        return False
    st = os.stat(path)
    tmp = f'{path}.{os.getpid()}.tmp'
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, st.st_mode & 0o777)
    with os.fdopen(fd, 'w', encoding='utf-8') as f:
        f.write(json.dumps(data, ensure_ascii=False, indent=2))
    os.replace(tmp, path)
    return True


def update_created(rs, rd):
    lst = projects.created_dirs()
    if any(under(d, rs) for d in lst):
        paths.atomic_write_json(projects.created_file(), [swap(d, rs, rd) for d in lst])


# ------------------------------------------------------------------ git
def _git(d, *args, timeout=10):
    try:
        return subprocess.run(['git', '-C', d, *args], capture_output=True, text=True, timeout=timeout)
    except (OSError, subprocess.SubprocessError):
        return None


def worktrees_before(rs):
    """-> ('main', [linked worktree paths]) | ('linked', []) | (None, []) for the folder about to move."""
    g = os.path.join(rs, '.git')
    if os.path.isfile(g):
        return 'linked', []
    if not os.path.isdir(g):
        return None, []
    r = _git(rs, 'worktree', 'list', '--porcelain')
    if not r or r.returncode != 0:
        return None, []
    wts = [ln[9:] for ln in r.stdout.splitlines() if ln.startswith('worktree ')]
    return 'main', [w for w in wts[1:]]


def repair_worktrees(kind, linked, rs, rd):
    """git keeps absolute paths in both directions between a repository and its worktrees. -> warning or None."""
    if kind == 'main' and linked:
        r = _git(rd, 'worktree', 'repair', *[swap(w, rs, rd) for w in linked if os.path.isdir(swap(w, rs, rd))])
    elif kind == 'linked':
        r = _git(rd, 'worktree', 'repair')
    else:
        return None
    if r is None or r.returncode != 0:
        return 'git worktree repair: ' + ((r.stderr or r.stdout).strip()[:200] if r else 'не запустился')
    return None


# ------------------------------------------------------------------ move
def move(src, dst, busy_fn=busy):
    """-> {path, chats, warnings}. Raises MoveError (nothing changed) before the folder is renamed;
    after that, every step is best effort and a failure becomes a warning."""
    rs = check_source(src)
    rd = check_target(dst, rs)
    b = busy_fn(rs)
    if b:
        raise MoveError('busy', 'В папке открыты сессии, сначала закройте их.', {'busy': b})
    kind, linked = worktrees_before(rs)
    os.makedirs(os.path.dirname(rd), exist_ok=True)
    try:
        os.rename(rs, rd)
    except OSError as e:
        if e.errno == 18:      # EXDEV: another file system; copying a project is not what the user asked for
            raise MoveError('not_allowed', 'Новая папка на другом диске: так перенести нельзя.')
        raise MoveError('internal', f'не удалось переименовать: {e.strerror or e}')
    warnings = []
    moved, w = move_chats(rs, rd)
    warnings += w
    for cfg in config_files():
        try:
            update_config(cfg, rs, rd)
        except (OSError, ValueError) as e:
            warnings.append(f'{paths.short_path(cfg)}: {e}')
    try:
        update_created(rs, rd)
    except OSError:
        pass
    try:
        groups.follow_move(rs, rd)
    except OSError:
        warnings.append('группа проекта не перенесена')
    if not under(rd, paths.P.projects_root):
        projects.remember_created(rd)     # outside ~/projects a folder without chats would drop out of the list
    w = repair_worktrees(kind, linked, rs, rd)
    if w:
        warnings.append(w)
    return {'path': rd, 'chats': moved, 'warnings': warnings}
