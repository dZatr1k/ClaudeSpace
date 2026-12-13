"""Claude Code accounts (BACKLOG 23): folders, registry, login through `claude auth login`, removal, new chats.

The fake claude (fixtures.FAKE_AUTH) keeps its login in <account folder>/.fake-login and accepts one code.
- a new account folder: private, shared items are links into ~/.claude, its own .claude.json takes only the MCP
  servers, the onboarding flags and the trusted folders of the main one;
- registry: names, the current account, folders made by hand are listed too, a broken file is an empty registry;
- login: the link comes from Claude Code's output, a wrong code is reported with Claude Code's words, cancel and
  expiry stop the child;
- removal never follows the links (~/.claude stays whole), never the main account, never one an open tab runs on;
- the agent end to end: new chats start with CLAUDE_CONFIG_DIR of the current account, limits per account, and the
  agent process opens no secret while doing all this.
"""
import ast
import json
import os
import stat
import sys
import time
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.realpath(__file__))))
from cclib import accounts, paths, tmux  # noqa: E402
from tests import fixtures as fx  # noqa: E402

GOOD = 'good-code#good-state'


class Env:
    """In-process: HOME, PATH (the fake claude) and paths.P point at a fake home."""

    def __init__(self):
        self.fh = fx.FakeHome()
        self.saved = dict(os.environ)
        for k in list(os.environ):
            if k.startswith(('XDG_', 'CLAUDE')):
                del os.environ[k]
        os.environ['HOME'] = self.fh.home
        os.environ['PATH'] = os.path.join(self.fh.home, '.local', 'bin') + os.pathsep + \
            self.saved.get('PATH', '/usr/bin:/bin')
        paths.reset(self.fh.home)
        accounts.forget_status()
        h = self.fh.home
        self.main_cfg = {
            'mcpServers': {'playwright': {'type': 'stdio', 'command': 'npx', 'args': ['-y', '@playwright/mcp']}},
            'hasCompletedOnboarding': True, 'lastOnboardingVersion': '2.1.346', 'autoUpdates': False,
            'oauthAccount': {'emailAddress': 'main@example.com', 'accountUuid': 'u-main'}, 'userID': 'secret-ish',
            'projects': {self.fh.alpha: {'hasTrustDialogAccepted': True, 'allowedTools': ['Bash']},
                         self.fh.beta: {'hasTrustDialogAccepted': False, 'mcpServers': {'x': {}}}}}
        with open(os.path.join(h, '.claude.json'), 'w') as f:
            json.dump(self.main_cfg, f)
        cd = os.path.join(h, '.claude')
        os.makedirs(os.path.join(cd, 'hooks'))
        for name, text in (('settings.json', '{"hooks": {}}'), ('CLAUDE.md', '# shared\n')):
            with open(os.path.join(cd, name), 'w') as f:
                f.write(text)

    def close(self):
        accounts.shutdown()
        accounts.forget_status()
        os.environ.clear()
        os.environ.update(self.saved)
        paths.reset()
        self.fh.cleanup()


class AccountsTest(unittest.TestCase):
    def setUp(self):
        self.env = Env()
        self.home = self.env.fh.home

    def tearDown(self):
        self.env.close()

    def test_create_links_shared_and_seeds_config(self):
        aid = accounts.create('Третий', 'third@example.com')
        self.assertEqual(aid, 'third')          # a Cyrillic name has no slug: the e-mail gives one
        d = os.path.join(self.home, '.claude-accounts', aid)
        self.assertEqual(stat.S_IMODE(os.stat(d).st_mode), 0o700)
        self.assertEqual(stat.S_IMODE(os.stat(os.path.dirname(d)).st_mode), 0o700)
        cd = os.path.join(self.home, '.claude')
        for item in ('projects', 'sessions', 'settings.json', 'hooks', 'CLAUDE.md', 'history.jsonl'):
            p = os.path.join(d, item)
            self.assertTrue(os.path.islink(p), item)
            self.assertEqual(os.readlink(p), os.path.join(cd, item))
        for own in ('.credentials.json', 'settings.local.json'):
            self.assertFalse(os.path.lexists(os.path.join(d, own)), own)
        cfg = os.path.join(d, '.claude.json')
        self.assertEqual(stat.S_IMODE(os.stat(cfg).st_mode), 0o600)
        with open(cfg) as f:
            seed = json.load(f)
        self.assertEqual(seed['mcpServers'], self.env.main_cfg['mcpServers'])
        self.assertIs(seed['hasCompletedOnboarding'], True)
        self.assertEqual(seed['projects'], {self.env.fh.alpha: {'hasTrustDialogAccepted': True}})
        for k in ('oauthAccount', 'userID'):
            self.assertNotIn(k, seed)
        reg = accounts.load_registry()
        self.assertEqual(reg['accounts'][aid]['name'], 'Третий')
        self.assertEqual(reg['accounts'][aid]['email'], 'third@example.com')

    def test_names_ids_and_duplicates(self):
        self.assertEqual(accounts.create('Work'), 'work')
        with self.assertRaises(accounts.AccountError) as e:
            accounts.create('work')
        self.assertEqual(e.exception.code, 'exists')
        with self.assertRaises(accounts.AccountError) as e:
            accounts.create('Основной')
        self.assertEqual(e.exception.code, 'exists')
        self.assertEqual(accounts.create('Work 2'), 'work-2')
        os.makedirs(os.path.join(self.home, '.claude-accounts', 'home'))    # taken by a stray folder
        self.assertEqual(accounts.create('Home'), 'home-2')
        for bad in ('', '   ', 'x' * 41, 'a\x07b'):
            with self.assertRaises(accounts.AccountError) as e:
                accounts.create(bad)
            self.assertEqual(e.exception.code, 'bad_request', repr(bad))
        with self.assertRaises(accounts.AccountError) as e:
            accounts.create('Mail', 'not an email')
        self.assertEqual(e.exception.code, 'bad_request')

    def test_list_status_and_adopted_folder(self):
        aid = accounts.create('Work', 'w@example.com')
        manual = os.path.join(self.home, '.claude-accounts', 'second')
        os.makedirs(manual)
        with open(os.path.join(manual, '.claude.json'), 'w') as f:
            f.write('{}')
        os.makedirs(os.path.join(self.home, '.claude-accounts', '.probe'))     # hidden: not an account
        r = accounts.list_all()
        self.assertEqual([a['id'] for a in r['accounts']], ['main', aid, 'second'])
        self.assertEqual(r['current'], 'main')
        by = {a['id']: a for a in r['accounts']}
        self.assertEqual(by['main']['name'], 'Основной')
        self.assertTrue(by['main']['main'] and by['main']['current'])
        self.assertEqual(by['main']['dir'], os.path.join(self.home, '.claude'))
        self.assertFalse(by[aid]['loggedIn'])
        self.assertEqual(by[aid]['email'], 'w@example.com')    # from the registry until Claude Code knows better
        with open(os.path.join(manual, '.fake-login'), 'w') as f:
            f.write('b@example.com')
        accounts.forget_status()
        s = accounts.one('second')
        self.assertTrue(s['loggedIn'])
        self.assertEqual((s['email'], s['plan'], s['name']), ('b@example.com', 'pro', 'second'))
        self.assertEqual(s['loginExpiresAt'], 1799720519101)
        accounts.remember('second', 'Второй')
        accounts.remember('main', 'Личный')
        names = {a['id']: a['name'] for a in accounts.list_all()['accounts']}
        self.assertEqual((names['second'], names['main']), ('Второй', 'Личный'))

    def test_status_parse_keeps_only_known_fields(self):
        st = accounts.parse_status(json.dumps({'loggedIn': True, 'email': 'a@b.c', 'subscriptionType': 'max',
                                               'loginExpiresAt': '2027-01-12T02:21:59Z', 'orgId': 'secret',
                                               'orgName': 'x'}))
        self.assertEqual(st, {'loggedIn': True, 'email': 'a@b.c', 'plan': 'max', 'loginExpiresAt': 1799720519000})
        self.assertIsNone(accounts.parse_status('not json'))
        self.assertEqual(accounts.parse_status('{"loggedIn": "yes", "email": "<x>", "subscriptionType": "a b"}'),
                         {'loggedIn': False, 'email': None, 'plan': None, 'loginExpiresAt': None})

    def test_broken_registry_is_empty(self):
        os.makedirs(paths.P.state, exist_ok=True)
        with open(accounts.registry_path(), 'w') as f:
            f.write('[1, 2')
        self.assertEqual(accounts.load_registry(), {'current': 'main', 'mainName': None, 'accounts': {}})
        with open(accounts.registry_path(), 'w') as f:
            json.dump({'current': '../x', 'accounts': {'Bad Id': {'name': 'x'}, 'ok': {'name': 7}}}, f)
        reg = accounts.load_registry()
        self.assertEqual(reg['current'], 'main')
        self.assertEqual(reg['accounts'], {'ok': {'name': 'ok', 'email': None, 'created': None}})

    def test_login_wrong_code_then_right_one(self):
        aid = accounts.create('Work', 'w@example.com')
        url = accounts.start_login(aid)
        self.assertTrue(url.startswith('https://claude.ai/oauth/authorize?z-test'), url)
        self.assertIn('login_hint=w@example.com', url)       # the registered e-mail is filled in
        self.assertTrue(accounts.one(aid)['loginPending'])
        with self.assertRaises(accounts.AccountError) as e:
            accounts.submit_code(aid, 'bad-code#bad-state')
        self.assertEqual(e.exception.code, 'login_failed')
        self.assertIn("wasn't accepted", e.exception.data['detail'])
        with self.assertRaises(accounts.AccountError) as e:       # that login is over
            accounts.submit_code(aid, GOOD)
        self.assertEqual(e.exception.code, 'not_found')
        accounts.start_login(aid, 'other@example.com')
        with self.assertRaises(accounts.AccountError) as e:
            accounts.submit_code(aid, 'no spaces allowed here')
        self.assertEqual(e.exception.code, 'bad_request')
        self.assertTrue(accounts.submit_code(aid, ' ' + GOOD + '\n'))
        a = accounts.one(aid)
        self.assertTrue(a['loggedIn'])
        self.assertEqual(a['email'], 'other@example.com')
        self.assertFalse(a['loginPending'])

    def test_login_of_the_main_account_uses_no_config_dir(self):
        accounts.start_login('main')
        self.assertTrue(accounts.submit_code('main', GOOD))
        self.assertTrue(os.path.isfile(os.path.join(self.home, '.claude', '.fake-login')))
        self.assertTrue(accounts.one('main')['loggedIn'])

    def test_cancel_and_expire_stop_the_child(self):
        aid = accounts.create('Work')
        accounts.start_login(aid)
        proc = accounts._logins[aid].proc
        self.assertTrue(accounts.cancel_login(aid))
        self.assertIsNotNone(proc.poll())
        self.assertFalse(accounts.cancel_login(aid))
        accounts.start_login(aid)
        proc = accounts._logins[aid].proc
        self.assertEqual(accounts.expire_logins(ttl=0), [aid])
        self.assertIsNotNone(proc.poll())

    def test_no_link_from_claude_is_an_error(self):
        lb = os.path.join(self.home, '.local', 'bin')
        os.unlink(os.path.join(lb, 'claude'))
        with open(os.path.join(lb, 'claude'), 'w') as f:
            f.write('#!/bin/sh\necho "Error: no network" >&2\nexit 3\n')
        os.chmod(os.path.join(lb, 'claude'), 0o755)
        aid = accounts.create('Work')
        with self.assertRaises(accounts.AccountError) as e:
            accounts.start_login(aid, wait=5)
        self.assertEqual(e.exception.code, 'login_failed')
        self.assertEqual(e.exception.data, {'detail': 'Error: no network'})

    def test_remove_keeps_the_shared_files(self):
        aid = accounts.create('Work')
        accounts.start_login(aid)
        accounts.submit_code(aid, GOOD)
        accounts.set_current(aid)
        self.assertEqual(accounts.current(), aid)
        cd = os.path.join(self.home, '.claude')
        before = sorted(os.listdir(cd))
        chat = self.env.fh.chat_path(self.env.fh.alpha, fx.ID_AI)
        with self.assertRaises(accounts.AccountError) as e:
            accounts.remove(aid, in_use={aid})
        self.assertEqual(e.exception.code, 'busy')
        with self.assertRaises(accounts.AccountError) as e:
            accounts.remove('main')
        self.assertEqual(e.exception.code, 'not_allowed')
        accounts.remove(aid)
        self.assertFalse(os.path.lexists(os.path.join(self.home, '.claude-accounts', aid)))
        self.assertEqual(sorted(os.listdir(cd)), before)
        self.assertTrue(os.path.isfile(chat))
        with open(os.path.join(cd, 'settings.json')) as f:
            self.assertEqual(f.read(), '{"hooks": {}}')
        self.assertNotIn(aid, accounts.load_registry()['accounts'])
        self.assertEqual(accounts.current(), 'main')
        with self.assertRaises(accounts.AccountError) as e:
            accounts.remove(aid)
        self.assertEqual(e.exception.code, 'not_found')

    def test_a_link_in_place_of_the_folder_is_not_followed(self):
        os.makedirs(os.path.join(self.home, '.claude-accounts'), mode=0o700)
        os.symlink(os.path.join(self.home, '.claude'), os.path.join(self.home, '.claude-accounts', 'evil'))
        self.assertNotIn('evil', [a['id'] for a in accounts.list_all()['accounts']])
        with self.assertRaises(accounts.AccountError):
            accounts._rmtree_account('evil')
        self.assertTrue(os.path.isdir(os.path.join(self.home, '.claude', 'projects')))

    def test_claude_command_sets_the_account_folder(self):
        cmd = tmux.claude_command('abc', '/home/u/.claude-accounts/a b')
        self.assertIn("export CLAUDE_CONFIG_DIR='/home/u/.claude-accounts/a b';", cmd)
        main = tmux.claude_command()
        self.assertIn('unset CLAUDECODE CLAUDE_CODE_ENTRYPOINT CLAUDE_CONFIG_DIR;', main)
        self.assertNotIn('export CLAUDE_CONFIG_DIR', main)

    def test_snapshot_reads_the_account_mark(self):
        rows = [['%1', 'a', '0', '1', '1', '1', '100', '1', '/w', 'claude', 'work'],
                ['%2', 'b', '0', '1', '1', '0', '100', '1', '/w', 'bash', ''],
                ['%3', 'c', '0', '1', '1', '0', '100', '1', '/w', 'bash', '../../x'],
                ['%4', 'd', '0', '1', '1', '0', '100', '1', '/w', 'bash']]
        sess, _ = tmux.parse_snapshot('\n'.join('\t'.join(r) for r in rows))
        self.assertEqual([s['account'] for s in sess], ['work', None, None, None])


class AgentAccountsTest(unittest.TestCase):
    """Through csagent, with the audit hook: the agent opens no secret of any account."""

    def setUp(self):
        fx.kill_tmux_server()
        self.fh = fx.FakeHome()
        self.log = os.path.join(self.fh.root, 'audit.log')
        self.ag = fx.AgentProc(self.fh, audit_log=self.log)
        self.ag.wait_event('projects_changed')

    def tearDown(self):
        self.ag.close()
        fx.kill_tmux_server()
        self.fh.cleanup()

    def ok(self, method, params=None, timeout=30):
        r = self.ag.call(method, params or {}, timeout=timeout)
        self.assertIn('result', r, (method, r))
        return r['result']

    def err(self, method, params=None):
        r = self.ag.call(method, params or {}, timeout=30)
        self.assertIn('error', r, (method, r))
        return r['error']

    def test_accounts_end_to_end(self):
        r = self.ok('accounts')
        self.assertEqual([a['id'] for a in r['accounts']], ['main'])
        acc = self.ok('account_create', {'name': 'Second', 'email': 'b@example.com'})['account']
        self.assertEqual((acc['id'], acc['loggedIn'], acc['email']), ('second', False, 'b@example.com'))
        self.assertEqual(self.err('account_create', {'name': 'second'})['code'], 'exists')
        url = self.ok('account_login', {'account': 'second'})['url']
        self.assertIn('login_hint=b@example.com', url)
        e = self.err('account_login_code', {'account': 'second', 'code': 'bad-code#bad-state'})
        self.assertEqual(e['code'], 'login_failed')
        self.assertNotIn('bad-code', json.dumps(e))
        self.ok('account_login', {'account': 'second'})
        acc = self.ok('account_login_code', {'account': 'second', 'code': GOOD})['account']
        self.assertTrue(acc['loggedIn'])
        self.ok('account_login', {'account': 'second'})
        self.assertEqual(self.ok('account_login_cancel', {'account': 'second'}), {'cancelled': True})
        self.assertEqual(self.err('account_login', {'account': 'nope'})['code'], 'not_found')
        self.assertEqual(self.err('account_login', {'account': '../x'})['code'], 'bad_request')

        lim = self.ok('limits', {'account': 'second', 'maxAge': 0})
        self.assertIn('checkedAt', lim)
        self.assertTrue(os.path.isfile(os.path.join(self.fh.home, '.cache', 'claudespace', 'limits-second.json')))
        self.assertEqual(self.err('limits', {'account': 'nope'})['code'], 'not_found')

        r = self.ok('account_current', {'account': 'second'})
        self.assertEqual(r['current'], 'second')
        s = self.ok('new_session', {'cwd': self.fh.alpha, 'name': 'acc'})        # no account: the current one
        self.assertEqual(s['account'], 'second')
        m = self.ok('new_session', {'cwd': self.fh.alpha, 'name': 'accmain', 'account': 'main'})
        self.assertEqual(m['account'], 'main')
        d = os.path.join(self.fh.home, '.claude-accounts', 'second')
        deadline = time.time() + 10
        while time.time() < deadline:
            a = fx.tmux('capture-pane', '-p', '-t', '=acc:').stdout
            b = fx.tmux('capture-pane', '-p', '-t', '=accmain:').stdout
            if 'fake claude' in a and 'fake claude' in b:
                break
            time.sleep(0.2)
        self.assertIn(f'cfg={d}', a)
        self.assertNotIn('cfg=', b)
        act = {x['name']: x for x in self.ok('list_active')['sessions']}
        self.assertEqual((act['acc']['account'], act['accmain']['account']), ('second', None))
        self.assertEqual(self.err('account_remove', {'account': 'second'})['code'], 'busy')
        self.ok('kill_session', {'session': 'acc'})
        r = self.ok('account_remove', {'account': 'second'})
        self.assertEqual([a['id'] for a in r['accounts']], ['main'])
        self.assertEqual(r['current'], 'main')
        self.assertFalse(os.path.lexists(d))
        self.assertFalse(os.path.exists(os.path.join(self.fh.home, '.cache', 'claudespace', 'limits-second.json')))
        self.assertEqual(self.err('account_remove', {'account': 'main'})['code'], 'not_allowed')
        self.ag.close()
        with open(self.log, encoding='utf-8') as f:
            opened = [ast.literal_eval(x) for x in f.read().splitlines()]
        bad = [p for p in opened if paths.is_denied(os.fsdecode(p) if isinstance(p, bytes) else p)]
        self.assertEqual(bad, [], 'agent opened denied files')


if __name__ == '__main__':
    unittest.main()
