"""Rename / move a project folder with its chats, memory, .claude.json entries and worktrees (BACKLOG 22)."""
import json
import os
import subprocess
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.realpath(__file__))))
from cclib import chats, paths, projectmove as pm, projects  # noqa: E402
from tests import fixtures as fx  # noqa: E402

ENV = {'GIT_AUTHOR_NAME': 'T', 'GIT_AUTHOR_EMAIL': 't@example.com', 'GIT_COMMITTER_NAME': 'T',
       'GIT_COMMITTER_EMAIL': 't@example.com'}


def git(cwd, *args):
    return subprocess.run(['git', '-C', cwd, *args], check=True, capture_output=True, text=True,
                          env={**os.environ, **ENV}).stdout


def idle(_rs):
    return []


def read_lines(p):
    with open(p, encoding='utf-8') as f:
        return [json.loads(x) for x in f if x.strip()]


class MoveTest(unittest.TestCase):
    def setUp(self):
        self.fh = fx.FakeHome()
        for k in ('XDG_CACHE_HOME', 'XDG_STATE_HOME'):
            os.environ.pop(k, None)
        os.environ['CSAGENT_TMUX_SOCKET'] = fx.TMUX_SOCKET + '-none'     # no server: no panes
        paths.reset(self.fh.home)
        chats.reset_memory()
        self.h = self.fh.home
        self.cp = os.path.join(self.h, '.claude', 'projects')
        self.arch = os.path.join(self.h, '.claude', 'cc-menu-archive')

    def tearDown(self):
        os.environ.pop('CSAGENT_TMUX_SOCKET', None)
        self.fh.cleanup()
        paths.reset()
        chats.reset_memory()

    def test_moves_folder_chats_archive_and_memory(self):
        a = self.fh.alpha
        new = os.path.join(self.h, 'work', 'Alpha2')            # the parent does not exist yet
        old_dir = os.path.join(self.cp, fx.enc(a))
        os.makedirs(os.path.join(old_dir, 'memory'))
        with open(os.path.join(old_dir, 'memory', 'MEMORY.md'), 'w') as f:
            f.write('- note\n')
        os.makedirs(os.path.join(old_dir, fx.ID_AI, 'subagents'))       # subagent logs of one chat
        # a prompt that mentions the old path as text keeps it: only "cwd" values are rewritten
        with open(self.fh.chat_path(a, fx.ID_CUSTOM), 'a', encoding='utf-8') as f:
            f.write(fx.user(f'что лежит в {a}? "cwd":"{a}"', '2026-11-02T10:00:09Z', a, fx.ID_CUSTOM))
        t0 = os.stat(self.fh.chat_path(a, fx.ID_AI)).st_mtime - 1000
        os.utime(self.fh.chat_path(a, fx.ID_AI), (t0, t0))
        projects.remember_created(a)
        before = {c['sid']: c for c in chats.load_index()}

        res = pm.move(a, '~/work/Alpha2/', busy_fn=idle)

        self.assertEqual(res['path'], new)
        self.assertEqual(res['warnings'], [])
        self.assertEqual(res['chats'], 5)               # AI, CUSTOM, CD, EMPTY and the archived one
        self.assertFalse(os.path.exists(a))
        self.assertTrue(os.path.isfile(os.path.join(new, 'CLAUDE.md')))
        new_dir = os.path.join(self.cp, fx.enc(new))
        self.assertFalse(os.path.exists(old_dir))
        self.assertTrue(os.path.isfile(os.path.join(new_dir, 'memory', 'MEMORY.md')))
        self.assertTrue(os.path.isdir(os.path.join(new_dir, fx.ID_AI, 'subagents')))
        self.assertTrue(os.path.isfile(os.path.join(self.arch, fx.enc(new), fx.ID_ARCH + '.jsonl')))
        self.assertFalse(os.path.exists(os.path.join(self.arch, fx.enc(a))))
        # cwd rewritten, subfolders too; everything else as it was
        cd = read_lines(os.path.join(new_dir, fx.ID_CD + '.jsonl'))
        self.assertEqual([x['cwd'] for x in cd], [os.path.join(new, 'sub'), new])
        ai = read_lines(os.path.join(new_dir, fx.ID_AI + '.jsonl'))
        self.assertEqual(ai[3], {'type': 'ai-title', 'aiTitle': 'Починка сборки', 'sessionId': fx.ID_AI})
        self.assertEqual(os.stat(os.path.join(new_dir, fx.ID_AI + '.jsonl')).st_mtime, t0)
        last = read_lines(os.path.join(new_dir, fx.ID_CUSTOM + '.jsonl'))[-1]
        self.assertEqual((last['cwd'], last['message']['content']), (new, f'что лежит в {a}? "cwd":"{a}"'))
        # the index follows without a re-parse; Beta is untouched
        after = {c['sid']: c for c in chats.load_index()}
        self.assertEqual(after[fx.ID_AI]['cwd'], new)
        self.assertEqual(after[fx.ID_AI]['title'], before[fx.ID_AI]['title'])
        self.assertTrue(after[fx.ID_ARCH]['archived'])
        self.assertEqual(after[fx.ID_SUMMARY]['path'], before[fx.ID_SUMMARY]['path'])
        dirs = [d for d, _ in projects.project_dirs([c for c in after.values() if not c['archived']])[0]]
        self.assertIn(new, dirs)
        self.assertNotIn(a, dirs)
        self.assertEqual(projects.created_dirs(), [new])
        chats.reset_memory()            # a fresh parse agrees with the carried-over entries
        self.assertEqual({c['sid']: c['cwd'] for c in chats.load_index()}[fx.ID_CD], new)

    def test_claude_json_of_every_account(self):
        a, b = self.fh.alpha, self.fh.beta
        main = os.path.join(self.h, '.claude.json')
        acc = os.path.join(self.h, '.claude-accounts', 'second')
        os.makedirs(acc)
        conf = {'numStartups': 3,
                'projects': {a: {'hasTrustDialogAccepted': True, 'mcpServers': {'x': {}}},
                             os.path.join(a, 'sub'): {'allowedTools': ['Bash']}, b: {'k': 1}},
                'githubRepoPaths': {'me/alpha': [a, a + '/.claude/worktrees/'], 'me/beta': [b]}}
        for p in (main, os.path.join(acc, '.claude.json')):
            with open(p, 'w') as f:
                json.dump(conf, f)
            os.chmod(p, 0o600)
        new = os.path.join(self.h, 'projects', 'Gamma')
        pm.move(a, new, busy_fn=idle)
        for p in (main, os.path.join(acc, '.claude.json')):
            with open(p) as f:
                d = json.load(f)
            self.assertEqual(d['projects'], {b: {'k': 1}, new: {'hasTrustDialogAccepted': True, 'mcpServers': {'x': {}}},
                                             os.path.join(new, 'sub'): {'allowedTools': ['Bash']}}, p)
            self.assertEqual(d['githubRepoPaths'], {'me/alpha': [new, new + '/.claude/worktrees/'], 'me/beta': [b]})
            self.assertEqual(d['numStartups'], 3)
            self.assertEqual(os.stat(p).st_mode & 0o777, 0o600)

    def test_refused(self):
        a, h = self.fh.alpha, self.h
        os.makedirs(os.path.join(h, 'projects', 'Busy'))
        cases = [
            ((h, '~/x'), 'not_allowed'),
            ((os.path.join(h, 'projects'), '~/p2'), 'not_allowed'),
            ((os.path.join(h, '.claude', 'projects'), '~/x'), 'not_allowed'),
            ((os.path.join(h, '.local', 'bin'), '~/x'), 'not_allowed'),
            ((os.path.join(h, '.ssh'), '~/x'), 'not_found'),
            ((os.path.join(h, 'nope'), '~/x'), 'not_found'),
            ((a, '/tmp/cs-outside'), 'not_allowed'),
            ((a, h), 'not_allowed'),
            ((a, '~/.ssh/alpha'), 'not_allowed'),
            ((a, '~/.claude/alpha'), 'not_allowed'),
            ((a, '~/.cache/alpha'), 'not_allowed'),
            ((a, a), 'bad_request'),
            ((a, a + '/'), 'bad_request'),
            ((a, os.path.join(a, 'sub', 'in')), 'bad_request'),
            ((a, os.path.join(h, 'projects', 'Busy')), 'exists'),
            ((a, os.path.join(a, 'CLAUDE.md', 'x')), 'bad_request'),
            ((a, ''), 'bad_request'),
        ]
        for (src, dst), code in cases:
            with self.assertRaises(pm.MoveError, msg=(src, dst)) as cm:
                pm.move(src, dst, busy_fn=idle)
            self.assertEqual(cm.exception.code, code, (src, dst, cm.exception.message))
        wt = os.path.join(a, '.claude', 'worktrees', 'fix')
        os.makedirs(wt)
        with self.assertRaises(pm.MoveError) as cm:
            pm.move(wt, '~/fix', busy_fn=idle)
        self.assertEqual(cm.exception.code, 'not_allowed')
        self.assertTrue(os.path.isdir(a))               # nothing moved on the way

    def test_busy(self):
        a = self.fh.alpha
        procs = {10: (1, 'bash', a), 11: (10, 'node', os.path.join(a, 'sub')), 20: (1, 'vite', a),
                 30: (1, 'bash', self.h), 31: (30, 'claude', a), 40: (1, 'x', self.fh.beta)}
        panes = [('alpha-1', 10, a), ('home', 30, self.h), ('beta', 99, os.path.join(a, 'sub'))]
        self.assertEqual(pm.busy(a, procs, panes, claude=[]), [
            {'kind': 'tmux', 'name': 'alpha-1'}, {'kind': 'tmux', 'name': 'beta'}, {'kind': 'tmux', 'name': 'home'},
            {'kind': 'process', 'name': 'vite', 'pid': 20}])
        self.assertEqual(pm.busy(self.fh.beta, procs, [], claude=[]), [{'kind': 'process', 'name': 'x', 'pid': 40}])
        # a Claude known only from its session file (no /proc)
        self.assertEqual(pm.busy(a, {}, [], claude=[{'pid': 5, 'cwd': a}]), [{'kind': 'process', 'name': 'claude',
                                                                              'pid': 5}])
        # a real process working inside: found through /proc, the move is refused and changes nothing
        p = subprocess.Popen(['sleep', '30'], cwd=os.path.join(a, 'sub'))
        try:
            self.assertIn({'kind': 'process', 'name': 'sleep', 'pid': p.pid}, pm.busy(a))
            with self.assertRaises(pm.MoveError) as cm:
                pm.move(a, '~/projects/Gamma')
            self.assertEqual(cm.exception.code, 'busy')
            self.assertIn({'kind': 'process', 'name': 'sleep', 'pid': p.pid}, cm.exception.data['busy'])
            self.assertTrue(os.path.isdir(a))
        finally:
            p.kill()
            p.wait()
        self.assertEqual(pm.busy(a), [])

    def test_worktrees_follow(self):
        a = self.fh.alpha
        git(a, 'add', 'CLAUDE.md')
        git(a, 'commit', '-qm', 'first')
        inner = os.path.join(a, '.claude', 'worktrees', 'fix')
        outer = os.path.join(self.h, 'wt-outside')
        git(a, 'worktree', 'add', '-q', '-b', 'fix', inner)
        git(a, 'worktree', 'add', '-q', '-b', 'out', outer)
        new = os.path.join(self.h, 'projects', 'Gamma')
        res = pm.move(a, new, busy_fn=idle)
        self.assertEqual(res['warnings'], [])
        ls = git(new, 'worktree', 'list', '--porcelain')
        self.assertIn('worktree ' + os.path.join(new, '.claude', 'worktrees', 'fix'), ls)
        self.assertIn('worktree ' + outer, ls)
        self.assertNotIn('prunable', ls)
        self.assertEqual(git(os.path.join(new, '.claude', 'worktrees', 'fix'), 'branch', '--show-current').strip(),
                         'fix')
        self.assertEqual(git(outer, 'rev-parse', '--show-toplevel').strip(), outer)
        self.assertEqual(git(outer, 'rev-parse', '--git-common-dir').strip(), os.path.join(new, '.git'))

    def test_folder_without_chats_stays_listed(self):
        b = os.path.join(self.h, 'projects', 'Empty')
        os.makedirs(b)
        new = os.path.join(self.h, 'work', 'Empty')
        pm.move(b, new, busy_fn=idle)
        dirs = [d for d, _ in projects.project_dirs([c for c in chats.load_index() if not c['archived']])[0]]
        self.assertIn(new, dirs)

    def test_shared_encoded_name(self):
        # ~/a-b and ~/a/b both encode to -home-...-a-b: moving one leaves the other's chats and the memory alone
        h = self.h
        ab, a_b = os.path.join(h, 'a-b'), os.path.join(h, 'a', 'b')
        os.makedirs(ab)
        os.makedirs(a_b)
        s1, s2 = fx.uuid4(), fx.uuid4()
        with open(self.fh.chat_path(ab, s1), 'w') as f:
            f.write(fx.user('чат a-b', '2026-11-01T10:00:00Z', ab, s1))
        with open(self.fh.chat_path(a_b, s2), 'w') as f:
            f.write(fx.user('чат a/b', '2026-11-01T10:00:00Z', a_b, s2))
        shared = os.path.join(self.cp, fx.enc(ab))
        os.makedirs(os.path.join(shared, 'memory'))
        res = pm.move(a_b, '~/c', busy_fn=idle)
        self.assertEqual(res['chats'], 1)
        self.assertTrue(os.path.isfile(os.path.join(shared, s1 + '.jsonl')))
        self.assertTrue(os.path.isdir(os.path.join(shared, 'memory')))
        self.assertTrue(os.path.isfile(os.path.join(self.cp, fx.enc(os.path.join(h, 'c')), s2 + '.jsonl')))

    def test_target_chats_folder_exists(self):
        # an old project once lived at the new path: its chats stay, ours join them
        a = self.fh.alpha
        new = os.path.join(self.h, 'projects', 'Gamma')
        old_sid = fx.uuid4()
        with open(self.fh.chat_path(new, old_sid), 'w') as f:
            f.write(fx.user('старый Gamma', '2026-10-01T10:00:00Z', new, old_sid))
        res = pm.move(a, new, busy_fn=idle)
        self.assertEqual(res['warnings'], [])
        self.assertEqual(projects.created_dirs(), [])        # inside ~/projects: listed anyway
        names = os.listdir(os.path.join(self.cp, fx.enc(new)))
        self.assertIn(old_sid + '.jsonl', names)
        self.assertIn(fx.ID_AI + '.jsonl', names)


class MoveProtocolTest(unittest.TestCase):
    """project_busy / project_move through a real csagent and tmux."""

    @classmethod
    def setUpClass(cls):
        cls.fh = fx.FakeHome()
        fx.kill_tmux_server()
        cls.ag = fx.AgentProc(cls.fh)
        cls.ag.wait_event('hello')

    @classmethod
    def tearDownClass(cls):
        cls.ag.close()
        fx.kill_tmux_server()
        cls.fh.cleanup()

    def test_busy_then_move(self):
        a = self.fh.alpha
        new = os.path.join(self.fh.home, 'projects', 'Gamma')
        self.assertEqual(self.ag.call('project_busy', {'path': a})['result'], {'busy': []})
        sess = self.ag.call('new_session', {'cwd': a})['result']['session']
        try:
            busy = self.ag.call('project_busy', {'path': a})['result']['busy']
            self.assertIn({'kind': 'tmux', 'name': sess}, busy)
            err = self.ag.call('project_move', {'from': a, 'to': new})['error']
            self.assertEqual(err['code'], 'busy')
            self.assertIn({'kind': 'tmux', 'name': sess}, err['data']['busy'])
        finally:
            self.ag.call('kill_session', {'session': sess})
        r = self.ag.call('project_move', {'from': a, 'to': new}, timeout=30)['result']
        self.assertEqual((r['project']['path'], r['project']['name'], r['from'], r['warnings']),
                         (new, 'Gamma', a, []))
        self.assertEqual(r['project']['chatCount'], 3)
        self.ag.wait_event('projects_changed', lambda d: any(x['path'] == new for x in d['full'])
                           and not any(x['path'] == a for x in d['full']), timeout=40)
        self.ag.wait_event('chats_changed', lambda d: any(c['id'] == fx.ID_AI and c['project'] == new
                                                           for c in d.get('upsert', d.get('full', []))), timeout=20)
        self.assertEqual(self.ag.call('project_busy', {'path': a})['error']['code'], 'not_found')
        self.assertEqual(self.ag.call('project_move', {'from': new, 'to': '/tmp/x'})['error']['code'], 'not_allowed')
        self.assertEqual(self.ag.call('project_move', {'from': new})['error']['code'], 'bad_request')


if __name__ == '__main__':
    unittest.main()
