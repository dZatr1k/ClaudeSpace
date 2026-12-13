#!/usr/bin/env -S python3 -I
"""Subscription limits of a Claude Code account: the numbers Claude Code's /usage shows (BACKLOG 24).

The agent never opens Claude Code's credentials (cclib/paths.py deny-list, enforced by an audit hook in its process).
This script is the one exception, and it runs outside the agent's process: the agent starts it as a child
(cclib/limits.py) and gets back only the limits. The script
- reads claudeAiOauth from <config dir>/.credentials.json (default ~/.claude; the folder must lie inside $HOME):
  the access token, its expiry and the plan name;
- sends the token to one place: GET https://api.anthropic.com/api/oauth/usage, the endpoint /usage asks;
- prints one JSON line built from whitelisted fields only: the plan, and for each limit its kind, percent, reset time
  and severity. The token, the refresh token and the raw answer are never printed, logged or written to disk.
It never refreshes an expired token: that would rotate the refresh token under Claude Code. It reports "expired"
instead, and Claude Code renews the token the next time it runs.

Tests point it at a local server with CLAUDESPACE_LIMITS_URL, which is honoured only for http://127.0.0.1, so the
token cannot be sent off the machine. Stdlib only, no imports from the agent.
"""
import datetime
import json
import os
import re
import sys
import time
import urllib.error
import urllib.parse
import urllib.request

URL = 'https://api.anthropic.com/api/oauth/usage'
VERSION = '1'
TIMEOUT = 12
WORD = re.compile(r'^[A-Za-z0-9_.-]{1,40}$')
SEVERITY = ('normal', 'warning', 'critical')
# an older answer has no "limits" list, only these objects: key -> (kind, group)
LEGACY = (('five_hour', 'session', 'session'), ('seven_day', 'weekly_all', 'weekly'),
          ('seven_day_opus', 'weekly_opus', 'weekly'), ('seven_day_sonnet', 'weekly_sonnet', 'weekly'))


class Fail(Exception):
    def __init__(self, code, detail=None):
        super().__init__(code)
        self.code = code
        self.detail = detail


def url():
    """The endpoint; a test override only when it points at this machine over plain http."""
    o = os.environ.get('CLAUDESPACE_LIMITS_URL')
    if o:
        u = urllib.parse.urlsplit(o)
        if u.scheme == 'http' and u.hostname == '127.0.0.1':
            return o
    return URL


def config_dir(arg):
    home = os.path.realpath(os.path.expanduser('~'))
    d = os.path.realpath(os.path.expanduser(arg) if arg else os.path.join(home, '.claude'))
    if d != home and not d.startswith(home + os.sep):
        raise Fail('bad_dir')
    return d


def credentials(d):
    """-> (token, expires_at_ms or None, plan, tier). Reads the one file and keeps only these fields."""
    try:
        with open(os.path.join(d, '.credentials.json'), encoding='utf-8') as f:
            o = json.load(f).get('claudeAiOauth')
    except (OSError, ValueError, AttributeError):
        raise Fail('no_login')
    if not isinstance(o, dict) or not isinstance(o.get('accessToken'), str) or not o['accessToken']:
        raise Fail('no_login')
    exp = o.get('expiresAt')
    exp = exp if isinstance(exp, (int, float)) and not isinstance(exp, bool) else None
    word = lambda v: v if isinstance(v, str) and WORD.match(v) else None    # noqa: E731
    return o['accessToken'], exp, word(o.get('subscriptionType')), word(o.get('rateLimitTier'))


def _num(v):
    return float(v) if isinstance(v, (int, float)) and not isinstance(v, bool) else None


def _ms(v):
    if not isinstance(v, str):
        return None
    try:
        dt = datetime.datetime.fromisoformat(v.replace('Z', '+00:00'))
    except ValueError:
        return None
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=datetime.timezone.utc)
    # the server's reset time jitters around the minute (01:00:00.44, then 00:59:59.98): keep the minute
    return int(round(dt.timestamp() / 60) * 60 * 1000)


def _word(v, default=None):
    return v if isinstance(v, str) and WORD.match(v) else default


def _severity(pct):
    return 'critical' if pct >= 90 else 'warning' if pct >= 75 else 'normal'


def normalize(body):
    """The endpoint's answer -> [{kind, group, percent, resetsAt, severity, active, scope}]; Fail('format') when no
    limit can be read from it (the answer changed)."""
    if not isinstance(body, dict):
        raise Fail('format')
    items = []
    for x in body.get('limits') if isinstance(body.get('limits'), list) else ():
        if not isinstance(x, dict):
            continue
        kind = _word(x.get('kind'))
        pct = _num(x.get('percent_precise'))
        pct = _num(x.get('percent')) if pct is None else pct
        if not kind or pct is None:
            continue
        items.append({'kind': kind, 'group': _word(x.get('group')), 'percent': max(0.0, min(pct, 1000.0)),
                      'resetsAt': _ms(x.get('resets_at')), 'severity': x.get('severity') if x.get('severity') in
                      SEVERITY else _severity(pct), 'active': x.get('is_active') is True,
                      'scope': x.get('scope')[:60] if isinstance(x.get('scope'), str) else None})
    if not items:
        for key, kind, group in LEGACY:
            v = body.get(key)
            pct = _num(v.get('utilization')) if isinstance(v, dict) else None
            if pct is None:
                continue
            items.append({'kind': kind, 'group': group, 'percent': max(0.0, min(pct, 1000.0)),
                          'resetsAt': _ms(v.get('resets_at')), 'severity': _severity(pct), 'active': False,
                          'scope': None})
    if not items:
        raise Fail('format')
    return items


def fetch(token, target=None):
    req = urllib.request.Request(target or url(), headers={
        'Authorization': 'Bearer ' + token, 'anthropic-beta': 'oauth-2025-04-20', 'Accept': 'application/json',
        'User-Agent': 'ClaudeSpace-limits/' + VERSION})
    try:
        with urllib.request.urlopen(req, timeout=TIMEOUT) as r:
            raw = r.read(1024 * 1024)
    except urllib.error.HTTPError as e:
        if e.code == 401:
            raise Fail('expired')
        if e.code == 403:
            raise Fail('denied')
        raise Fail('http', 'HTTP %d' % e.code)
    except (urllib.error.URLError, OSError) as e:
        reason = getattr(e, 'reason', None) or e
        raise Fail('network', str(reason)[:120])
    try:
        return json.loads(raw.decode('utf-8'))
    except (ValueError, UnicodeDecodeError):
        raise Fail('format')


def run(dir_arg=None, now=None):
    now = time.time() if now is None else now
    plan = tier = None
    try:
        token, exp, plan, tier = credentials(config_dir(dir_arg))
        if exp is not None and exp / 1000 < now + 30:
            raise Fail('expired')
        items = normalize(fetch(token))
        return {'ok': True, 'plan': plan, 'tier': tier, 'items': items}
    except Fail as e:
        out = {'ok': False, 'error': e.code, 'plan': plan, 'tier': tier}
        if e.detail:
            out['detail'] = e.detail
        return out


def main(argv):
    d = None
    if len(argv) == 2 and argv[0] == '--config-dir':
        d = argv[1]
    elif argv:
        print(json.dumps({'ok': False, 'error': 'usage'}))
        return 2
    print(json.dumps(run(d), ensure_ascii=False))
    return 0


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
