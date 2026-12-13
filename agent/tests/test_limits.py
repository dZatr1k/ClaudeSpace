"""Subscription limits (BACKLOG 24): limits.py reads the token and asks the endpoint, the agent only gets the limits.

- limits.py against a local server: the answer is parsed (the "limits" list and the older five_hour/seven_day shape),
  errors are named, an expired token is not even sent, the token never appears in what the script prints;
- what limits.py opens and where it connects (audit hook): only <config dir>/.credentials.json and 127.0.0.1;
- the URL override is ignored unless it points at 127.0.0.1, the config dir must lie inside $HOME;
- cclib.limits: cache, last good limits kept on a failure, unknown fields dropped; the agent method end to end.
"""
import ast
import http.server
import json
import os
import shutil
import subprocess
import sys
import tempfile
import threading
import time
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.realpath(__file__))))
from cclib import limits as climits, paths  # noqa: E402
from tests import fixtures as fx  # noqa: E402

SCRIPT = os.path.join(fx.AGENT_DIR, 'limits.py')
TOKEN = 'sk-ant-oat01-TEST-TOKEN-must-not-leak'
REFRESH = 'sk-ant-ort01-TEST-REFRESH-must-not-leak'

ANSWER = {
    'five_hour': {'utilization': 3.0, 'resets_at': '2026-12-14T01:00:00.441887+00:00'},
    'seven_day': {'utilization': 0.0, 'resets_at': '2026-12-15T07:00:00.441908+00:00'},
    'limits': [
        {'kind': 'session', 'group': 'session', 'percent': 3, 'severity': 'normal',
         'resets_at': '2026-12-14T01:00:00.441887+00:00', 'scope': None, 'is_active': True, 'percent_precise': 2.7},
        {'kind': 'weekly_all', 'group': 'weekly', 'percent': 81, 'severity': 'warning',
         'resets_at': '2026-12-15T06:59:59.976+00:00', 'scope': None, 'is_active': False},
    ],
    'spend': {'disclaimer': 'x' * 50},
}
LEGACY = {'five_hour': {'utilization': 95.0, 'resets_at': '2026-12-14T01:00:00Z'},
          'seven_day': {'utilization': 10.0, 'resets_at': None}, 'seven_day_opus': None}


class Server:
    """http://127.0.0.1:<port>/ answering with (status, body); remembers the Authorization headers it saw."""

    def __init__(self):
        self.status, self.body, self.auth = 200, ANSWER, []
        outer = self

        class H(http.server.BaseHTTPRequestHandler):
            def do_GET(self):
                outer.auth.append(self.headers.get('Authorization'))
                data = outer.body if isinstance(outer.body, bytes) else json.dumps(outer.body).encode()
                self.send_response(outer.status)
                self.send_header('Content-Type', 'application/json')
                self.send_header('Content-Length', str(len(data)))
                self.end_headers()
                self.wfile.write(data)

            def log_message(self, *a):
                pass

        self.httpd = http.server.HTTPServer(('127.0.0.1', 0), H)
        self.url = 'http://127.0.0.1:%d/api/oauth/usage' % self.httpd.server_port
        threading.Thread(target=self.httpd.serve_forever, daemon=True).start()

    def close(self):
        self.httpd.shutdown()
        self.httpd.server_close()


class HelperTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.srv = Server()

    @classmethod
    def tearDownClass(cls):
        cls.srv.close()

    def setUp(self):
        self.home = os.path.realpath(tempfile.mkdtemp(prefix='cs-limits-'))
        self.cd = os.path.join(self.home, '.claude')
        os.makedirs(self.cd)
        self.srv.status, self.srv.body, self.srv.auth = 200, ANSWER, []
        self.creds()

    def tearDown(self):
        shutil.rmtree(self.home, ignore_errors=True)

    def creds(self, expires_in=3600, cd=None, **over):
        o = {'accessToken': TOKEN, 'refreshToken': REFRESH, 'expiresAt': int((time.time() + expires_in) * 1000),
             'scopes': ['user:inference'], 'subscriptionType': 'pro', 'rateLimitTier': 'default_claude_ai'}
        o.update(over)
        with open(os.path.join(cd or self.cd, '.credentials.json'), 'w') as f:
            json.dump({'claudeAiOauth': o, 'mcpOAuth': {'x': {'accessToken': 'other'}}}, f)

    def run_script(self, *args, url=None, code=None):
        env = {'HOME': self.home, 'PATH': '/usr/bin:/bin', 'CLAUDESPACE_LIMITS_URL': url or self.srv.url}
        cmd = [sys.executable, '-I', '-c', code] if code else [sys.executable, '-I', SCRIPT]
        r = subprocess.run(cmd + list(args), capture_output=True, text=True, env=env, timeout=30)
        for secret in (TOKEN, REFRESH, 'other'):
            self.assertNotIn(secret, r.stdout + r.stderr)
        return json.loads(r.stdout.strip().splitlines()[-1])

    def test_limits_list(self):
        d = self.run_script()
        self.assertTrue(d['ok'], d)
        self.assertEqual((d['plan'], d['tier']), ('pro', 'default_claude_ai'))
        self.assertEqual([(i['kind'], i['group'], i['percent'], i['severity'], i['active']) for i in d['items']],
                         [('session', 'session', 2.7, 'normal', True), ('weekly_all', 'weekly', 81.0, 'warning', False)])
        # reset times keep the minute: the server's jitter (06:59:59.976) does not show as 06:59
        self.assertEqual(d['items'][0]['resetsAt'], 1797210000000)
        self.assertEqual(d['items'][1]['resetsAt'], 1797318000000)
        self.assertEqual(self.srv.auth, ['Bearer ' + TOKEN])
        self.assertEqual(set(d), {'ok', 'plan', 'tier', 'items'})   # nothing else of the answer is passed on

    def test_older_answer_shape(self):
        self.srv.body = LEGACY
        d = self.run_script()
        self.assertTrue(d['ok'], d)
        self.assertEqual([(i['kind'], i['percent'], i['severity'], i['resetsAt']) for i in d['items']],
                         [('session', 95.0, 'critical', 1797210000000), ('weekly_all', 10.0, 'normal', None)])

    def test_unknown_answer_is_format_error(self):
        for body in ({'something': 'new'}, {'limits': [{'kind': 'x'}]}, [1, 2], b'<html>'):
            self.srv.body = body
            self.assertEqual(self.run_script()['error'], 'format', body)

    def test_http_errors(self):
        for status, code in ((401, 'expired'), (403, 'denied'), (500, 'http'), (429, 'http')):
            self.srv.status = status
            d = self.run_script()
            self.assertEqual(d['error'], code, status)
            self.assertEqual(d['plan'], 'pro')
        self.assertEqual(self.run_script()['detail'], 'HTTP 429')

    def test_expired_token_is_not_sent(self):
        self.creds(expires_in=-60)
        self.assertEqual(self.run_script()['error'], 'expired')
        self.assertEqual(self.srv.auth, [])

    def test_no_login(self):
        os.unlink(os.path.join(self.cd, '.credentials.json'))
        self.assertEqual(self.run_script()['error'], 'no_login')
        for content in ('not json', '[]', '{"claudeAiOauth": {"accessToken": ""}}', '{"mcpOAuth": {}}'):
            with open(os.path.join(self.cd, '.credentials.json'), 'w') as f:
                f.write(content)
            self.assertEqual(self.run_script()['error'], 'no_login', content)
        self.assertEqual(self.srv.auth, [])

    def test_network_error(self):
        d = self.run_script(url='http://127.0.0.1:9/nothing')
        self.assertEqual(d['error'], 'network')

    def test_plan_fields_are_words_only(self):
        self.creds(subscriptionType='pro"; rm -rf ~', rateLimitTier='x' * 80)
        d = self.run_script()
        self.assertEqual((d['plan'], d['tier']), (None, None))

    def test_config_dir_must_be_inside_home(self):
        other = os.path.join(self.home, 'accounts', 'b')
        os.makedirs(other)
        self.creds(cd=other, subscriptionType='max')
        self.assertEqual(self.run_script('--config-dir', other)['plan'], 'max')
        for bad in ('/etc', self.home + '/..', '/tmp'):
            self.assertEqual(self.run_script('--config-dir', bad)['error'], 'bad_dir', bad)
        self.assertEqual(self.run_script('--bogus')['error'], 'usage')

    def test_url_override_only_for_loopback(self):
        sys.path.insert(0, fx.AGENT_DIR)
        try:
            import limits as helper
        finally:
            sys.path.remove(fx.AGENT_DIR)
        old = os.environ.get('CLAUDESPACE_LIMITS_URL')
        try:
            for bad in ('https://127.0.0.1/x', 'http://evil.example/x', 'http://127.0.0.1.evil.example/x',
                        'http://localhost:80/x', 'file:///etc/passwd', 'http://[::1]/x'):
                os.environ['CLAUDESPACE_LIMITS_URL'] = bad
                self.assertEqual(helper.url(), helper.URL, bad)
            os.environ['CLAUDESPACE_LIMITS_URL'] = 'http://127.0.0.1:5000/u'
            self.assertEqual(helper.url(), 'http://127.0.0.1:5000/u')
        finally:
            if old is None:
                os.environ.pop('CLAUDESPACE_LIMITS_URL', None)
            else:
                os.environ['CLAUDESPACE_LIMITS_URL'] = old
        self.assertEqual(helper.URL, 'https://api.anthropic.com/api/oauth/usage')

    def test_opens_only_the_credentials_and_connects_only_here(self):
        """Audit hook in the script's process: files it opens under $HOME and every address it connects to."""
        log = os.path.join(self.home, 'audit.log')
        code = ('import sys, runpy\n'
                f'_log = open({log!r}, "a", buffering=1)\n'
                'def _rec(ev, args):\n'
                '    if ev == "open" and isinstance(args[0], (str, bytes)):\n'
                '        _log.write(repr(("open", args[0])) + "\\n")\n'
                '    elif ev == "socket.connect":\n'
                '        _log.write(repr(("connect", args[1])) + "\\n")\n'
                'sys.addaudithook(_rec)\n'
                f'sys.argv = [{SCRIPT!r}]\n'
                f'runpy.run_path({SCRIPT!r}, run_name="__main__")\n')
        self.assertTrue(self.run_script(code=code)['ok'])
        with open(log) as f:
            events = [ast.literal_eval(x) for x in f.read().splitlines()]
        opened = {os.fsdecode(p) for ev, p in events if ev == 'open'}
        in_home = {p for p in opened if os.path.realpath(p).startswith(self.home + os.sep) and p != log}
        self.assertEqual(in_home, {os.path.join(self.cd, '.credentials.json')})
        hosts = {a[0] for ev, a in events if ev == 'connect' and isinstance(a, tuple)}
        self.assertEqual(hosts, {'127.0.0.1'})


class CacheTest(unittest.TestCase):
    def setUp(self):
        self.home = tempfile.mkdtemp(prefix='cs-limits-c-')
        for k in ('XDG_CACHE_HOME', 'XDG_STATE_HOME'):
            os.environ.pop(k, None)
        paths.reset(self.home)
        self.calls = 0
        self.answer = {'ok': True, 'plan': 'pro', 'tier': None, 'items': [
            {'kind': 'session', 'group': 'session', 'percent': 40.0, 'resetsAt': 1797210000000, 'severity': 'normal',
             'active': True, 'scope': None}]}

    def tearDown(self):
        paths.reset()
        shutil.rmtree(self.home, ignore_errors=True)

    def run_fake(self):
        self.calls += 1
        return json.loads(json.dumps(self.answer))

    def test_cached_for_max_age(self):
        a = climits.limits(max_age=60, run=self.run_fake)
        self.assertTrue(a['ok'])
        self.assertEqual(a['at'], a['checkedAt'])
        b = climits.limits(max_age=60, run=self.run_fake)
        self.assertEqual((self.calls, b['items']), (1, a['items']))
        climits.limits(max_age=0, run=self.run_fake)
        self.assertEqual(self.calls, 2)

    def test_failure_keeps_last_good_limits(self):
        good = climits.limits(max_age=0, run=self.run_fake)
        time.sleep(0.01)
        self.answer = {'ok': False, 'error': 'expired', 'plan': 'pro'}
        bad = climits.limits(max_age=0, run=self.run_fake)
        self.assertFalse(bad['ok'])
        self.assertEqual(bad['error'], 'expired')
        self.assertEqual(bad['items'], good['items'])
        self.assertEqual(bad['at'], good['at'])
        self.assertGreater(bad['checkedAt'], good['checkedAt'])
        # a failure is cached too (no hammering), and a later success replaces it
        self.assertEqual(climits.limits(max_age=60, run=self.run_fake)['error'], 'expired')
        self.answer['ok'], self.answer['items'] = True, good['items']
        self.assertTrue(climits.limits(max_age=0, run=self.run_fake)['ok'])

    def test_first_failure_has_no_limits(self):
        self.answer = {'ok': False, 'error': 'no_login'}
        d = climits.limits(max_age=0, run=self.run_fake)
        self.assertEqual((d['ok'], d['items'], d['at'], d['error']), (False, [], None, 'no_login'))

    def test_items_are_cleaned(self):
        dirty = [{'kind': 'session', 'percent': 5, 'token': TOKEN, 'severity': 'boom', 'resetsAt': 'x'},
                 {'kind': 'bad kind!', 'percent': 1}, {'kind': 'weekly_all', 'percent': True}, 'junk']
        self.assertEqual(climits.clean_items(dirty), [
            {'kind': 'session', 'group': None, 'percent': 5.0, 'resetsAt': None, 'severity': 'normal',
             'active': False, 'scope': None}])

    def test_script_output_is_checked(self):
        fake = os.path.join(self.home, 'limits.py')
        for out, err in (('', 'helper'), ('garbage', 'helper'),
                         ('{"ok": false, "error": "rm -rf"}', 'helper'),
                         ('{"ok": true, "items": []}', 'format'),
                         ('{"ok": false, "error": "expired", "detail": "%s"}' % ('d' * 500), 'expired')):
            with open(fake, 'w') as f:
                f.write('import sys\nsys.stdout.write(%r)\n' % out)
            orig = climits.script_path
            climits.script_path = lambda: fake
            try:
                r = climits.run_script()
            finally:
                climits.script_path = orig
            self.assertEqual((r['ok'], r['error']), (False, err), out)
            self.assertLessEqual(len(r.get('detail', '')), 120)


class AgentMethodTest(unittest.TestCase):
    """limits through csagent: the agent's own process never opens the credentials (test_security covers the
    rest of the methods), and the answer reaches the client."""

    @classmethod
    def setUpClass(cls):
        cls.srv = Server()
        cls.fh = fx.FakeHome()
        paths.reset(cls.fh.home)

    @classmethod
    def tearDownClass(cls):
        cls.srv.close()
        fx.kill_tmux_server()
        cls.fh.cleanup()
        paths.reset()

    def test_limits_method(self):
        cred = os.path.join(self.fh.home, '.claude', '.credentials.json')
        with open(cred) as f:
            before = f.read()
        log = os.path.join(self.fh.root, 'audit-limits.log')
        try:
            with open(cred, 'w') as f:
                json.dump({'claudeAiOauth': {'accessToken': TOKEN, 'expiresAt': int((time.time() + 3600) * 1000),
                                             'subscriptionType': 'max'}}, f)
            ag = fx.AgentProc(self.fh, audit_log=log, env={'CLAUDESPACE_LIMITS_URL': self.srv.url})
            try:
                r = ag.call('limits', {'maxAge': 0}, timeout=60)['result']
                self.assertTrue(r['ok'], r)
                self.assertEqual(r['plan'], 'max')
                self.assertEqual([i['kind'] for i in r['items']], ['session', 'weekly_all'])
                self.assertNotIn(TOKEN, json.dumps(r))
                self.assertEqual(ag.call('limits', {'maxAge': 'x'})['error']['code'], 'bad_request')
            finally:
                ag.close()
        finally:
            with open(cred, 'w') as f:
                f.write(before)
        with open(log) as f:
            opened = [os.fsdecode(ast.literal_eval(x)) for x in f.read().splitlines()]
        self.assertFalse([p for p in opened if paths.is_denied(p)], 'the agent itself opened a denied file')
        with open(os.path.join(self.fh.home, '.cache', 'claudespace', 'limits.json')) as f:
            self.assertNotIn(TOKEN, f.read())


if __name__ == '__main__':
    unittest.main()
