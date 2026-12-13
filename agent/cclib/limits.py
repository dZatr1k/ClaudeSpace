"""Subscription limits (BACKLOG 24): the agent's side of limits.py.

The agent never opens Claude Code's credentials. limits.py (next to csagent.py) does, in its own process: it reads
the access token, asks the endpoint Claude Code's /usage asks and prints only the limits. Here we run it, keep only
the fields we know (again: the agent forwards nothing it did not check) and cache the answer in
~/.cache/claudespace/limits.json, so the PC and the phone together ask the endpoint at most once per maxAge.

Every Claude Code account has its own cache (limits.json for the main one, limits-<id>.json for the others, BACKLOG
23): limits.py gets the account's folder with --config-dir.

A failed check keeps the last good limits with their time: when the token has expired because no chat ran for hours,
the last numbers and their reset times are still the best answer (usage of an idle account only goes down). The
caller shows that time next to them.
"""
import json
import os
import re
import subprocess
import sys
import threading
import time

from . import paths
from .paths import safe_open

SCRIPT = 'limits.py'
TIMEOUT = 25
ERRORS = ('no_login', 'expired', 'denied', 'http', 'network', 'format', 'bad_dir', 'helper')
SEVERITY = ('normal', 'warning', 'critical')
WORD = re.compile(r'^[A-Za-z0-9_.-]{1,40}$')
_lock = threading.Lock()


def script_path():
    return os.path.join(os.path.dirname(os.path.dirname(os.path.realpath(__file__))), SCRIPT)


def cache_path(account=None):
    name = 'limits.json' if not account or account == 'main' else f'limits-{account}.json'
    return os.path.join(paths.P.cache, name)


def _word(v):
    return v if isinstance(v, str) and WORD.match(v) else None


def _int(v):
    return int(v) if isinstance(v, (int, float)) and not isinstance(v, bool) else None


def clean_item(x):
    """One limit as the app gets it, or None if it is not one."""
    if not isinstance(x, dict) or not _word(x.get('kind')):
        return None
    pct = x.get('percent')
    if not isinstance(pct, (int, float)) or isinstance(pct, bool):
        return None
    return {'kind': x['kind'], 'group': _word(x.get('group')), 'percent': max(0.0, min(float(pct), 1000.0)),
            'resetsAt': _int(x.get('resetsAt')),
            'severity': x.get('severity') if x.get('severity') in SEVERITY else 'normal',
            'active': x.get('active') is True,
            'scope': x.get('scope')[:60] if isinstance(x.get('scope'), str) else None}


def clean_items(v):
    return [i for i in (clean_item(x) for x in (v if isinstance(v, list) else ())) if i][:12]


def run_script(timeout=TIMEOUT, config_dir=None):
    """limits.py's answer: {ok: True, plan, tier, items} or {ok: False, error, detail?, plan?, tier?}.
    config_dir: a second account's CLAUDE_CONFIG_DIR; None for ~/.claude."""
    p = script_path()
    if not os.path.isfile(p):
        return {'ok': False, 'error': 'helper', 'detail': 'limits.py не установлен'}
    args = [sys.executable, '-I', p] + (['--config-dir', config_dir] if config_dir else [])
    try:
        r = subprocess.run(args, capture_output=True, text=True, timeout=timeout, stdin=subprocess.DEVNULL)
    except subprocess.TimeoutExpired:
        return {'ok': False, 'error': 'network', 'detail': 'нет ответа за %d с' % timeout}
    except (OSError, subprocess.SubprocessError) as e:
        return {'ok': False, 'error': 'helper', 'detail': str(e)[:120]}
    lines = (r.stdout or '').strip().splitlines()
    try:
        d = json.loads(lines[-1]) if lines else None
    except ValueError:
        d = None
    if not isinstance(d, dict):
        return {'ok': False, 'error': 'helper', 'detail': 'код %d' % r.returncode}
    out = {'ok': d.get('ok') is True, 'plan': _word(d.get('plan')), 'tier': _word(d.get('tier'))}
    if out['ok']:
        out['items'] = clean_items(d.get('items'))
        if not out['items']:
            return {'ok': False, 'error': 'format', 'plan': out['plan'], 'tier': out['tier']}
    else:
        out['error'] = d.get('error') if d.get('error') in ERRORS else 'helper'
        if isinstance(d.get('detail'), str):
            out['detail'] = d['detail'][:120]
    return out


def read_cache(account=None):
    try:
        with safe_open(cache_path(account)) as f:
            d = json.load(f)
    except (OSError, ValueError):
        return None
    if not isinstance(d, dict) or not isinstance(d.get('checkedAt'), int):
        return None
    d['items'] = clean_items(d.get('items'))
    return d


def limits(max_age=60, run=None, account=None, config_dir=None):
    """-> {ok, plan, tier, items, at, checkedAt, error?, detail?}. at: when items were read (None: never);
    checkedAt: the last attempt. ok False keeps the last good items with their at. account/config_dir: a second
    Claude Code account (its own cache file); None for the main one."""
    if run is None:
        run = (lambda: run_script(config_dir=config_dir)) if config_dir else run_script
    with _lock:                  # the PC and the phone asking at once start one limits.py, not two
        c = read_cache(account)
        now = time.time()
        if c and 0 <= now * 1000 - c['checkedAt'] < max_age * 1000:
            return c
        r = run()
        ms = int(now * 1000)
        if r.get('ok'):
            res = {'ok': True, 'plan': r.get('plan'), 'tier': r.get('tier'), 'items': r['items'], 'at': ms,
                   'checkedAt': ms}
        else:
            res = {'ok': False, 'plan': r.get('plan') or (c or {}).get('plan'),
                   'tier': r.get('tier') or (c or {}).get('tier'), 'items': (c or {}).get('items') or [],
                   'at': (c or {}).get('at') if (c or {}).get('items') else None, 'checkedAt': ms,
                   'error': r.get('error') or 'helper'}
            if r.get('detail'):
                res['detail'] = r['detail']
        try:
            paths.atomic_write_json(cache_path(account), res)
        except OSError:
            pass
        return res
