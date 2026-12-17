"""Project groups in the project list (BACKLOG 21): names only, nothing on disk moves.

Kept by the agent (~/.local/state/claudespace/project-groups.json) so every app on this VM and the phone see the
same groups: {"v": 1, "groups": [{"id", "name", "collapsed"}], "projects": {"<path>": "<group id>"}}.
A project belongs to at most one group; groups do not nest.
"""
import json
import os
import secrets
import threading

from . import paths
from .paths import safe_open

MAX_GROUPS = 50
MAX_NAME = 40
_lock = threading.RLock()


class GroupError(ValueError):
    def __init__(self, code, message):
        super().__init__(code, message)
        self.code, self.message = code, message


def state_file():
    return os.path.join(paths.P.state, 'project-groups.json')


def _clean_name(name):
    if not isinstance(name, str):
        return None
    s = ' '.join(name.split())
    return s if 0 < len(s) <= MAX_NAME else None


def load():
    """-> {'groups': [...], 'projects': {path: id}}; a missing or broken file is an empty state."""
    try:
        with safe_open(state_file()) as f:
            data = json.load(f)
    except (OSError, ValueError):
        data = {}
    groups, ids = [], set()
    for g in data.get('groups') or [] if isinstance(data, dict) else []:
        if isinstance(g, dict) and isinstance(g.get('id'), str) and g['id'] not in ids and _clean_name(g.get('name')):
            groups.append({'id': g['id'], 'name': _clean_name(g['name']), 'collapsed': bool(g.get('collapsed'))})
            ids.add(g['id'])
    raw = data.get('projects') if isinstance(data, dict) else None
    projects = {p: i for p, i in (raw or {}).items() if isinstance(p, str) and i in ids} if isinstance(raw, dict) else {}
    return {'groups': groups, 'projects': projects}


def _save(st):
    # folders that are gone drop out; a group stays even when empty (it was made on purpose)
    st = {'v': 1, 'groups': st['groups'],
          'projects': {p: i for p, i in st['projects'].items() if os.path.isdir(p)}}
    paths.atomic_write_json(state_file(), st)
    return {'groups': st['groups'], 'projects': st['projects']}


def _find(st, gid):
    g = next((g for g in st['groups'] if g['id'] == gid), None)
    if not g:
        raise GroupError('not_found', 'группы нет')
    return g


def _check_unique(st, name, skip=None):
    low = name.casefold()
    if any(g['name'].casefold() == low and g['id'] != skip for g in st['groups']):
        raise GroupError('exists', f'Группа «{name}» уже есть.')


def create(name, path=None):
    """New group; with path, the project goes into it at once (the menu's «Новая группа…»). -> (state, id)."""
    n = _clean_name(name)
    if not n:
        raise GroupError('bad_request', f'Название группы: от 1 до {MAX_NAME} символов.')
    with _lock:
        st = load()
        _check_unique(st, n)
        if len(st['groups']) >= MAX_GROUPS:
            raise GroupError('too_large', f'Групп уже {MAX_GROUPS}, больше не помещается.')
        gid = 'g' + secrets.token_hex(4)
        st['groups'].append({'id': gid, 'name': n, 'collapsed': False})
        if path:
            st['projects'][path] = gid
        return _save(st), gid


def edit(gid, name=None, collapsed=None):
    with _lock:
        st = load()
        g = _find(st, gid)
        if name is not None:
            n = _clean_name(name)
            if not n:
                raise GroupError('bad_request', f'Название группы: от 1 до {MAX_NAME} символов.')
            _check_unique(st, n, skip=gid)
            g['name'] = n
        if collapsed is not None:
            g['collapsed'] = bool(collapsed)
        return _save(st)


def delete(gid):
    """The group goes; its projects stay in the list without a group."""
    with _lock:
        st = load()
        _find(st, gid)
        st['groups'] = [g for g in st['groups'] if g['id'] != gid]
        st['projects'] = {p: i for p, i in st['projects'].items() if i != gid}
        return _save(st)


def assign(path, gid):
    """Put the project at path into group gid (None: out of any group)."""
    with _lock:
        st = load()
        if gid is None:
            st['projects'].pop(path, None)
        else:
            _find(st, gid)
            st['projects'][path] = gid
        return _save(st)


def follow_move(rs, rd):
    """A project folder moved (projectmove): its group, and those of folders inside it, go along."""
    with _lock:
        st = load()
        moved = {p: i for p, i in st['projects'].items() if p == rs or p.startswith(rs + '/')}
        if not moved:
            return
        for p, i in moved.items():
            del st['projects'][p]
            st['projects'][rd + p[len(rs):]] = i
        _save(st)
