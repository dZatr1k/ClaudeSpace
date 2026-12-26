"""ccusage: the current 5-hour window and usage by day, project and model.

ccusage reads transcripts, gigabytes of them. What cannot change any more is read once (daily_by_folder, window).
It runs without --offline: it downloads the public price list, because the one built into it lacks newer models and
counts them as free. Without a network it falls back to the built-in list by itself."""
import collections
import contextlib
import datetime
import glob
import json
import os
import shutil
import subprocess
import tempfile
import threading
import time

from . import paths
from .chats import parse_ts
from .paths import safe_open


def ccusage_path():
    return shutil.which('ccusage', path=paths.P.local_bin + os.pathsep + os.environ.get('PATH', ''))


def _env(config=None):
    # ccusage is a node script (#!/usr/bin/env node): node lives in ~/.local/bin too
    env = dict(os.environ)
    parts = env.get('PATH', '').split(os.pathsep)
    if paths.P.local_bin not in parts:
        env['PATH'] = os.pathsep.join([paths.P.local_bin] + [x for x in parts if x])
    if config:
        env['CLAUDE_CONFIG_DIR'] = config
    return env


def low_priority():
    """nice/ionice prefix (whichever is installed): ccusage reads every transcript, hundreds of MB, and must not
    slow down the chats and terminals running on the VM at the same time."""
    pre = []
    if shutil.which('nice'):
        pre += ['nice', '-n', '10']
    if shutil.which('ionice'):
        pre += ['ionice', '-c', '2', '-n', '7']     # best effort, lowest priority (idle class could wait forever)
    return pre


def _run(cmd, timeout=20, config=None):
    """stdout of a ccusage call; raises RuntimeError with a short reason if it failed or printed nothing.
    config: another Claude config folder to read."""
    try:
        r = subprocess.run(low_priority() + cmd, capture_output=True, text=True, timeout=timeout,
                           env=_env(config))
    except subprocess.TimeoutExpired:
        raise RuntimeError('ccusage не ответил за %d с' % timeout)
    except (OSError, subprocess.SubprocessError) as e:
        raise RuntimeError('ccusage не запустился: %s' % e)
    if r.returncode != 0 or not r.stdout.strip():
        err = (r.stderr or '').strip().splitlines()
        raise RuntimeError('ccusage: ' + (err[-1][:160] if err else 'код %d' % r.returncode))
    return r.stdout


def usage(max_age=60):
    P = paths.P
    d = _cached(P.usage_cache, max_age)
    if d and 'weekTokens' in d:
        return d
    now = time.time()
    res = {'ok': False, 'block': None, 'days': [], 'weekTokens': 0, 'at': int(now * 1000)}
    exe = ccusage_path()
    if not exe:
        return dict(res, error='ccusage не установлен')
    w = window(max_age)
    if not w['ok']:
        return dict(res, error=w['error'])
    try:
        by_day = daily_by_folder(exe, 7, now)
    except RuntimeError as e:
        return dict(res, error=str(e))
    except (ValueError, TypeError, AttributeError):
        return dict(res, error='ccusage: непонятный ответ')
    a = w['active']
    if a:
        res['block'] = dict(tokens=a['tokens'], costUsd=a['costUsd'], leftMin=_left(a['end'] / 1000, now),
                            models=a['models'], tpm=a['tpm'])
    for day, folders in by_day.items():
        if folders:
            res['days'].append(dict(day=day, tokens=sum(f['t'] for f in folders.values()),
                                    costUsd=sum(f['c'] for f in folders.values())))
    res.update(ok=True, weekTokens=sum(x['tokens'] for x in res['days']))
    _store(P.usage_cache, res)      # only successful results are cached; a failure is retried on the next call
    return res


def _num(x):
    return x if isinstance(x, (int, float)) and not isinstance(x, bool) else 0


def _cached(path, max_age=None):
    """A successful result written less than max_age seconds ago (None: of any age), or None."""
    try:
        # a file from the future (the clock went back) is not fresh
        if max_age is not None and not 0 <= time.time() - os.path.getmtime(path) < max_age:
            return None
        with safe_open(path) as f:
            d = json.load(f)
        return d if isinstance(d, dict) and d.get('ok') else None
    except (OSError, ValueError):
        return None


def _store(path, data):
    try:
        paths.atomic_write_json(path, data)
    except OSError:
        pass


# ------------------------------------------------------------------ the current 5-hour window
WINDOW_TIMEOUT = 110     # a full `ccusage blocks` under load: 17 s for 3.5 GB of transcripts, 56 s on a busy VM
_window_lock = threading.Lock()


def _left(end, now):
    return max(0, int((end - now) // 60))


def _active_block(blocks, now):
    for b in (blocks or {}).get('blocks', []) or []:
        start, end = parse_ts(b.get('startTime')), parse_ts(b.get('endTime'))
        if not b.get('isActive') or b.get('isGap') or not start or not end:
            continue
        burn, pr = b.get('burnRate') or {}, b.get('projection') or {}
        return {'start': int(start * 1000), 'end': int(end * 1000), 'tokens': _num(b.get('totalTokens')),
                'costUsd': _num(b.get('costUSD')), 'tpm': _num(burn.get('tokensPerMinute')) or None,
                'costPerHour': _num(burn.get('costPerHour')) or None, 'leftMin': _left(end, now),
                'projectedTokens': _num(pr.get('totalTokens')) or None,
                'projectedCostUsd': _num(pr.get('totalCost')) or None,
                'models': [str(m) for m in b.get('models') or []]}
    return None


@contextlib.contextmanager
def _recent_transcripts(since):
    """A temporary Claude config folder with only the transcripts written since `since`. Hard links: ccusage skips
    symlinks. Raises OSError when linking is impossible (the cache is on another file system)."""
    P = paths.P
    os.makedirs(P.cache, exist_ok=True)
    for old in glob.glob(os.path.join(P.cache, 'usage-links-*')):     # left by an agent killed half-way
        if time.time() - os.path.getmtime(old) > 3600:
            shutil.rmtree(old, ignore_errors=True)
    base = tempfile.mkdtemp(prefix='usage-links-', dir=P.cache)
    try:
        os.mkdir(os.path.join(base, 'projects'))
        # both places ccusage reads by default
        for root in (os.path.join(P.claude_dir, 'projects'), os.path.join(P.home, '.config', 'claude', 'projects')):
            for d, _, names in os.walk(root):
                for n in names:
                    src = os.path.join(d, n)
                    try:
                        if not n.endswith('.jsonl') or os.stat(src).st_mtime < since:
                            continue
                        dst = os.path.join(base, 'projects', os.path.relpath(d, root))
                        os.makedirs(dst, exist_ok=True)
                        os.link(src, os.path.join(dst, n))
                    except FileNotFoundError:     # deleted or moved meanwhile
                        continue
        yield base
    finally:
        shutil.rmtree(base, ignore_errors=True)


def _window_again(exe, start, now):
    """The window known to start at `start` (ms), from the transcripts written since then, or None.

    `ccusage blocks` reads every transcript whatever the options: a block starts where the chain of the earlier ones
    ends. Until the known block ends its start cannot move, and all its records are in files written after the start.
    The shorter history could still split into other blocks, so only an answer with the same start is taken."""
    try:
        with _recent_transcripts(start / 1000) as config:
            a = _active_block(json.loads(_run([exe, 'blocks', '--active', '--json'], 40, config)), now)
    except (OSError, RuntimeError, ValueError, TypeError, AttributeError):
        return None
    return a if a and a['start'] == start else None


def window(max_age=120):
    """-> {ok, active: the current 5-hour block of ccusage or None, at} or {ok: False, error, at}."""
    cache = os.path.join(paths.P.cache, 'usage-window.json')
    with _window_lock:
        d = _cached(cache, max_age)
        if d:
            return d
        now = time.time()
        at = int(now * 1000)
        exe = ccusage_path()
        if not exe:
            return {'ok': False, 'error': 'ccusage не установлен', 'at': at}
        known = (_cached(cache) or {}).get('active') or {}
        try:
            a = _window_again(exe, known['start'], now) if known.get('end', 0) > at else None
            if not a:
                a = _active_block(json.loads(_run([exe, 'blocks', '--active', '--json'],
                                                  WINDOW_TIMEOUT)), now)
        except RuntimeError as e:
            return {'ok': False, 'error': str(e), 'at': at}
        except (ValueError, TypeError, AttributeError):
            return {'ok': False, 'error': 'ccusage: непонятный ответ', 'at': at}
        res = {'ok': True, 'active': a, 'at': at}
        _store(cache, res)
        return res


# ------------------------------------------------------------------ usage by day and transcript folder
REPORT_DAYS = (7, 14, 30)
TOP_PROJECTS = 8
PRICE_RETRY = 6 * 3600     # how often kept days are read again for the price of a model that had none
_days_lock = threading.Lock()


def _day(now, back=0):
    return (datetime.date.fromtimestamp(now) - datetime.timedelta(days=back)).isoformat()


def _days_file():
    return os.path.join(paths.P.cache, 'usage-days.json')


def _days_key(exe):
    """What the kept days depend on: the rules of this ccusage version, where prices come from (0.7.25 kept days with
    the built-in ones) and the time zone that cuts days. None = the version could not be read."""
    try:
        return f'{_run([exe, "--version"]).strip()} online {time.timezone} {time.tzname[0]}'
    except RuntimeError:
        return None


def _parse_daily(data):
    """`ccusage claude daily --instances --breakdown` -> {day: {transcript folder: {t: tokens, c: cost,
    m: {model: [tokens, cost]}}}}"""
    out = {}
    for folder, rows in ((data or {}).get('projects') or {}).items():
        for x in rows or []:
            models = {}
            for m in x.get('modelBreakdowns') or []:
                agg = models.setdefault(str(m.get('modelName') or '?'), [0, 0])
                agg[0] += sum(_num(m.get(k)) for k in
                              ('inputTokens', 'outputTokens', 'cacheCreationTokens', 'cacheReadTokens'))
                agg[1] += _num(m.get('cost'))
            out.setdefault(str(x.get('date')), {})[folder] = {
                't': _num(x.get('totalTokens')), 'c': _num(x.get('totalCost')), 'm': models}
    return out


def _unpriced(folders):
    return any(tok and not cost for f in folders.values() for tok, cost in f['m'].values())


def _tokens(folders):
    return sum(f['t'] for f in folders.values())


def daily_by_folder(exe, days, now):
    """_parse_daily for the last `days` days, all of them present, oldest first.

    Days before yesterday do not change any more. They are read once and kept in usage-days.json, so ccusage gets
    `--since` yesterday and skips the files that were not written since. The kept days outlive deleted transcripts.
    A day with a model that had no price yet (no network, a new model) is read again every PRICE_RETRY.
    Raises RuntimeError / ValueError."""
    wanted = [_day(now, i) for i in range(days - 1, -1, -1)]
    closed = wanted[:-2]
    with _days_lock:
        key = _days_key(exe)
        saved = _cached(_days_file()) or {}
        kept, read = saved.get('days') or {}, saved.get('read') or {}
        if key and saved.get('key') != key:
            kept, read = {}, {}
        missing = [d for d in closed if d not in kept
                   or _unpriced(kept[d]) and not 0 <= now - read.get(d, 0) < PRICE_RETRY]
        since = missing[0] if missing else wanted[-2]
        fresh = _parse_daily(json.loads(_run([exe, 'claude', 'daily', '--instances', '--breakdown', '--json',
                                              '--since', since.replace('-', '')], 55)))
        if missing:
            for d in missing:
                again = fresh.get(d, {})
                if d not in kept or _tokens(again) >= _tokens(kept[d]):     # less = transcripts were deleted
                    kept[d] = again
                read[d] = int(now)
            oldest = _day(now, max(REPORT_DAYS))
            _store(_days_file(), {'ok': True, 'key': key or saved.get('key'),
                                  'days': {d: v for d, v in sorted(kept.items()) if d >= oldest},
                                  'read': {d: v for d, v in sorted(read.items()) if d >= oldest}})
    return {d: kept[d] if d in closed else fresh.get(d, {}) for d in wanted}


def move_folders(names):
    """A project moved (projectmove): its transcript folders have new names, {old: new}, in the kept days too."""
    with _days_lock:
        saved = _cached(_days_file())
        if not saved or not names:
            return
        for day, folders in (saved.get('days') or {}).items():
            out = {}
            for name, f in folders.items():
                to = out.setdefault(names.get(name, name), {'t': 0, 'c': 0, 'm': {}})
                to['t'] += f['t']
                to['c'] += f['c']
                for m, (tok, cost) in f['m'].items():
                    was = to['m'].get(m, [0, 0])
                    to['m'][m] = [was[0] + tok, was[1] + cost]
            saved['days'][day] = out
        _store(_days_file(), saved)
    for days in REPORT_DAYS:
        with contextlib.suppress(OSError):
            os.unlink(_report_cache(days))


# ------------------------------------------------------------------ report for the «Расход» charts
def _report_cache(days):
    return os.path.join(paths.P.cache, f'usage-report-{days}.json')


def build_report(by_day, index, now):
    """Pure: daily_by_folder(...) + the chat index -> the report. A transcript folder belongs to the project where
    most of its chats run."""
    from . import projects as _projects   # display names
    first = next(iter(by_day))
    cwds, last = {}, {}
    for c in index:
        name = os.path.basename(os.path.dirname(c['path']))
        if c.get('cwd'):
            cwds.setdefault(name, collections.Counter())[c['cwd']] += 1
        if c.get('last_ts'):
            last.setdefault(name, []).append(_day(c['last_ts']))
    daily, models, projs, seen = [], {}, {}, set()
    for day, folders in by_day.items():
        row = {'day': day, 'tokens': 0, 'costUsd': 0, 'models': {}}
        for name, f in folders.items():
            row['tokens'] += f['t']
            row['costUsd'] += f['c']
            for m, (tok, cost) in f['m'].items():
                row['models'][m] = row['models'].get(m, 0) + tok
                agg = models.setdefault(m, {'name': m, 'tokens': 0, 'costUsd': 0})
                agg['tokens'] += tok
                agg['costUsd'] += cost
            folder = cwds[name].most_common(1)[0][0] if name in cwds else None
            p = projs.setdefault(folder, {'folder': folder, 'label': _projects.display_name(folder) if folder else None,
                                          'tokens': 0, 'costUsd': 0, 'chats': 0})
            p['tokens'] += f['t']
            p['costUsd'] += f['c']
            if name not in seen:
                seen.add(name)
                p['chats'] += sum(1 for d in last.get(name, []) if d >= first)
        daily.append(row)
    plist = sorted(projs.values(), key=lambda p: -p['tokens'])
    named = [p for p in plist if p['folder']][:TOP_PROJECTS]
    rest = [p for p in plist if p not in named]
    if rest:
        named.append({'folder': None, 'label': None, 'tokens': sum(p['tokens'] for p in rest),
                      'costUsd': sum(p['costUsd'] for p in rest), 'chats': sum(p['chats'] for p in rest)})
    return {'ok': True, 'days': len(daily), 'daily': daily, 'projects': named,
            'models': sorted(models.values(), key=lambda m: -m['tokens']),
            'totalTokens': sum(d['tokens'] for d in daily), 'totalCostUsd': sum(d['costUsd'] for d in daily),
            'at': int(now * 1000)}


def report(days=7, index=(), max_age=120):
    """-> build_report(...) or {ok: False, error}; cached per period for max_age seconds."""
    days = days if days in REPORT_DAYS else 7
    d = _cached(_report_cache(days), max_age)
    if d:
        return d
    now = time.time()
    bad = {'ok': False, 'days': days, 'at': int(now * 1000)}
    exe = ccusage_path()
    if not exe:
        return dict(bad, error='ccusage не установлен')
    try:
        res = build_report(daily_by_folder(exe, days, now), index, now)
    except RuntimeError as e:
        return dict(bad, error=str(e))
    except (ValueError, TypeError, AttributeError):
        return dict(bad, error='ccusage: непонятный ответ')
    _store(_report_cache(days), res)
    return res
