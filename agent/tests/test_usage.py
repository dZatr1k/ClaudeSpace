"""cclib.usage: ccusage is found and runs although ~/.local/bin is not on PATH (SSH exec); failures are reported."""
import datetime
import json
import os
import shutil
import stat
import sys
import tempfile
import time
import unittest
from unittest import mock

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.realpath(__file__))))
from cclib import paths, usage  # noqa: E402
from tests import fixtures as fx  # noqa: E402

FAKE_NODE = """#!/bin/sh
# stands in for node: runs the "script" with sh
exec /bin/sh "$@"
"""

# like the real ccusage: a script whose interpreter is only in ~/.local/bin
FAKE_CCUSAGE = """#!/usr/bin/env fakenode
case "$1" in
  blocks) echo '{"blocks":[{"totalTokens":1234,"costUSD":0.5,"startTime":"2098-12-31T19:00:00Z","endTime":"2099-01-01T00:00:00Z","isActive":true,"models":["m"]}]}' ;;
  claude) echo '{"projects":{"-p":[{"date":"'$(date +%F)'","totalTokens":5000,"totalCost":1.5}]}}' ;;
  --version) echo 'ccusage 1' ;;
esac
"""


class UsageTest(unittest.TestCase):
    def setUp(self):
        self.home = tempfile.mkdtemp(prefix='cs-usage-')
        self.bin = os.path.join(self.home, '.local', 'bin')
        os.makedirs(self.bin)
        self.old_path = os.environ.get('PATH', '')
        for k in ('XDG_CACHE_HOME', 'XDG_STATE_HOME'):
            os.environ.pop(k, None)
        paths.reset(self.home)
        os.environ['PATH'] = '/usr/bin:/bin'  # what a non-login SSH exec gets

    def tearDown(self):
        os.environ['PATH'] = self.old_path
        paths.reset()
        shutil.rmtree(self.home, ignore_errors=True)

    def write(self, name, body):
        p = os.path.join(self.bin, name)
        with open(p, 'w') as f:
            f.write(body)
        os.chmod(p, stat.S_IRWXU)

    def test_runs_node_script_without_local_bin_on_path(self):
        self.write('fakenode', FAKE_NODE)
        self.write('ccusage', FAKE_CCUSAGE)
        r = usage.usage(max_age=0)
        self.assertTrue(r['ok'], r)
        self.assertEqual(r['weekTokens'], 5000)
        self.assertEqual(r['block']['tokens'], 1234)
        with open(paths.P.usage_cache) as f:
            self.assertTrue(json.load(f)['ok'])

    def test_failure_is_an_error_not_zero_usage_and_not_cached(self):
        self.write('ccusage', '#!/usr/bin/env missing-interpreter\n')
        r = usage.usage(max_age=0)
        self.assertFalse(r['ok'])
        self.assertIn('ccusage', r['error'])
        self.assertFalse(os.path.exists(paths.P.usage_cache))

    def test_not_installed(self):
        r = usage.usage(max_age=0)
        self.assertFalse(r['ok'])
        self.assertEqual(r['error'], 'ccusage не установлен')


NOW = time.mktime((2026, 11, 14, 12, 0, 0, 0, 0, -1))


def day(back):
    return (datetime.date(2026, 11, 14) - datetime.timedelta(days=back)).isoformat()


def iso(ts):
    return datetime.datetime.fromtimestamp(ts, datetime.timezone.utc).strftime('%Y-%m-%dT%H:%M:%S.000Z')


class Fake:
    """Stands in for usage._run: answers from `rows` / `block` and remembers what was asked."""

    def __init__(self):
        self.version, self.rows, self.block, self.calls = 'ccusage 1', {}, None, []
        self.recent = None      # the block an incomplete set of transcripts gives; None = the same one

    def __call__(self, cmd, timeout=20, config=None):
        if cmd[1] == '--version':
            if self.version is None:
                raise RuntimeError('ccusage не ответил')
            return self.version
        assert '--offline' not in cmd, 'the built-in price list lacks newer models'
        if cmd[1] == 'claude':
            since = cmd[-1]
            self.calls.append(('daily', since))
            return json.dumps({'projects': {f: [x for x in rows if x['date'].replace('-', '') >= since]
                                            for f, rows in self.rows.items()}})
        links = sorted(n for _, _, names in os.walk(config) for n in names) if config else None
        self.calls.append(('blocks', links))
        b = self.recent if config and self.recent else self.block
        return json.dumps({'blocks': [b] if b else []})


def row(date, tokens, cost=1.0, model='opus'):
    return {'date': date, 'totalTokens': tokens, 'totalCost': cost,
            'modelBreakdowns': [{'modelName': model, 'inputTokens': tokens, 'cost': cost}]}


def block(start, tokens):
    return {'startTime': iso(start), 'endTime': iso(start + 5 * 3600), 'isActive': True, 'totalTokens': tokens,
            'costUSD': 3, 'burnRate': {'tokensPerMinute': 5, 'costPerHour': 1},
            'projection': {'totalTokens': 900, 'totalCost': 9}, 'models': ['opus']}


class CacheCase(unittest.TestCase):
    def setUp(self):
        self.fh = fx.FakeHome()
        paths.reset(self.fh.home)
        self.cc = Fake()
        self.now = NOW
        for p in (mock.patch.object(usage, '_run', self.cc), mock.patch.object(usage, 'ccusage_path', lambda: 'ccusage'),
                  mock.patch.object(usage.time, 'time', lambda: self.now)):
            p.start()
            self.addCleanup(p.stop)
        self.addCleanup(self.fh.cleanup)
        self.addCleanup(paths.reset)


class DaysTest(CacheCase):
    def tokens(self, days=7):
        r = usage.report(days, [], max_age=0)
        self.assertTrue(r['ok'], r)
        return {d['day']: d['tokens'] for d in r['daily'] if d['tokens']}

    def test_days_before_yesterday_are_read_once(self):
        self.cc.rows = {'-a': [row(day(i), 100 + i) for i in range(6, -1, -1)]}
        first = self.tokens()
        self.assertEqual(first, {day(i): 100 + i for i in range(7)})
        self.assertEqual(self.cc.calls, [('daily', '20261108')])
        # whatever ccusage would say about the old days now (a transcript was deleted), they stay; new ones move on
        self.cc.rows = {'-a': [row(day(1), 1001), row(day(0), 1000)]}
        self.cc.calls.clear()
        self.assertEqual(self.tokens(), {**first, day(1): 1001, day(0): 1000})
        self.assertEqual(self.cc.calls, [('daily', '20261113')])

    def test_a_longer_period_and_a_new_day_read_only_what_is_missing(self):
        self.cc.rows = {'-a': [row(day(i), 100 + i) for i in range(20, -2, -1)]}
        self.tokens(7)
        self.assertEqual(len(self.tokens(14)), 14)
        self.assertEqual(self.cc.calls[-1], ('daily', '20261101'))
        self.now += 86400       # yesterday became the day before yesterday
        self.assertEqual(len(self.tokens(7)), 7)
        self.assertEqual(self.cc.calls[-1], ('daily', '20261113'))
        self.tokens(14)
        self.assertEqual(self.cc.calls[-1], ('daily', '20261114'))

    def test_a_new_ccusage_reads_the_days_again(self):
        self.cc.rows = {'-a': [row(day(4), 100, cost=0)]}
        self.tokens()
        self.cc.rows = {'-a': [row(day(4), 100, cost=7)]}
        self.cc.version = None      # did not answer: no reason to throw the days away
        self.assertEqual(usage.report(7, [], max_age=0)['totalCostUsd'], 0)
        self.cc.version = 'ccusage 2'       # knows the price of a new model
        self.assertEqual(usage.report(7, [], max_age=0)['totalCostUsd'], 7)

    def test_a_day_without_a_price_is_read_again_later(self):
        cost = lambda: usage.report(7, [], max_age=0)['totalCostUsd']  # noqa: E731
        self.cc.rows = {'-a': [row(day(5), 10, cost=1), row(day(4), 100, cost=0), row(day(3), 100, cost=0)]}
        self.assertEqual(cost(), 1)
        # the price is known now, but the transcripts of one day are partly deleted
        self.cc.rows = {'-a': [row(day(5), 10, cost=9), row(day(4), 100, cost=7), row(day(3), 60, cost=4)]}
        self.now += 3600
        self.assertEqual(cost(), 1)
        self.assertEqual(self.cc.calls[-1], ('daily', '20261113'))
        self.now += usage.PRICE_RETRY
        self.assertEqual(cost(), 8)     # a day that had its price keeps it, no tokens are lost
        self.assertEqual(self.cc.calls[-1], ('daily', '20261110'))
        self.assertEqual(self.tokens()[day(3)], 100)
        self.assertEqual(self.cc.calls[-1], ('daily', '20261113'))

    def test_a_moved_project_keeps_its_days(self):
        self.cc.rows = {'-a': [row(day(4), 100)], '-b': [row(day(4), 5)]}
        self.tokens()
        usage.move_folders({'-a': '-b'})
        self.cc.rows = {}
        index = [{'path': '/x/-b/1.jsonl', 'cwd': '/b', 'last_ts': NOW}]
        self.assertFalse(os.path.exists(usage._report_cache(7)))    # the ready report has the old folder
        r = usage.report(7, index, max_age=0)
        self.assertEqual([(p['folder'], p['tokens']) for p in r['projects']], [('/b', 105)])
        self.assertEqual(r['models'], [{'name': 'opus', 'tokens': 105, 'costUsd': 2.0}])

    def test_projects_and_models(self):
        alpha = os.path.join(self.fh.home, 'projects', 'Alpha')
        self.cc.rows = {'-alpha': [row(day(9), 999), row(day(3), 200, 2.0), row(day(0), 50, 0.5, 'haiku')],
                        '-gone': [row(day(0), 50, 0.5)]}
        index = [{'path': f'/x/-alpha/{i}.jsonl', 'cwd': alpha, 'last_ts': NOW - i * 86400} for i in (0, 3, 9)]
        index.append({'path': '/x/-alpha/s.jsonl', 'cwd': alpha + '/sub', 'last_ts': None})
        r = usage.report(7, index, max_age=0)
        self.assertEqual([d['day'] for d in r['daily']], [day(i) for i in range(6, -1, -1)])
        self.assertEqual(r['daily'][-1]['models'], {'haiku': 50, 'opus': 50})
        self.assertEqual((r['totalTokens'], r['totalCostUsd']), (300, 3.0))
        self.assertEqual([(p['label'], p['tokens'], p['chats']) for p in r['projects']],
                         [('Alpha', 250, 2), (None, 50, 0)])
        self.assertEqual([(m['name'], m['tokens']) for m in r['models']], [('opus', 250), ('haiku', 50)])


class WindowTest(CacheCase):
    def setUp(self):
        super().setUp()
        self.start = NOW - 3600
        self.cc.block = block(self.start, 300)
        for d, _, names in os.walk(os.path.join(self.fh.home, '.claude', 'projects')):
            for f in names:
                os.utime(os.path.join(d, f), (NOW - 9 * 86400,) * 2)
        self.live = self.fh.chat_path(self.fh.alpha, fx.ID_CUSTOM)
        os.utime(self.live, (NOW - 60,) * 2)

    def test_the_same_window_is_read_from_fresh_transcripts_only(self):
        w = usage.window(0)
        self.assertEqual((w['active']['tokens'], w['active']['tpm'], w['active']['projectedTokens']), (300, 5, 900))
        self.assertEqual(w['active']['leftMin'], 240)
        self.assertEqual(self.cc.calls, [('blocks', None)])
        self.cc.block = block(self.start, 400)
        self.assertEqual(usage.window(0)['active']['tokens'], 400)
        self.assertEqual(self.cc.calls[1:], [('blocks', [fx.ID_CUSTOM + '.jsonl'])])
        self.assertTrue(os.path.getsize(self.live))     # the link was removed, not the chat
        self.assertEqual([n for n in os.listdir(paths.P.cache) if n.startswith('usage-links')], [])

    def test_everything_is_read_when_the_start_differs_links_fail_or_the_window_is_over(self):
        usage.window(0)
        self.cc.recent = block(self.start + 1800, 1)
        self.cc.calls.clear()
        self.assertEqual(usage.window(0)['active']['tokens'], 300)
        self.assertEqual([c[1] for c in self.cc.calls], [[fx.ID_CUSTOM + '.jsonl'], None])
        self.cc.calls.clear()
        with mock.patch.object(usage.os, 'link', side_effect=OSError(18, 'EXDEV')):
            self.assertEqual(usage.window(0)['active']['tokens'], 300)
        self.assertEqual(self.cc.calls, [('blocks', None)])
        self.now = self.start + 5 * 3600 + 1
        self.cc.block = None
        self.cc.calls.clear()
        self.assertEqual(usage.window(0), {'ok': True, 'active': None, 'at': int(self.now * 1000)})
        self.assertEqual(self.cc.calls, [('blocks', None)])


if __name__ == '__main__':
    unittest.main()
