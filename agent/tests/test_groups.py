"""Project groups in the project list (BACKLOG 21)."""
import json
import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.realpath(__file__))))
from cclib import groups, paths, projectmove  # noqa: E402
from tests import fixtures as fx  # noqa: E402


class GroupsTest(unittest.TestCase):
    def setUp(self):
        self.fh = fx.FakeHome()
        for k in ('XDG_CACHE_HOME', 'XDG_STATE_HOME'):
            os.environ.pop(k, None)
        paths.reset(self.fh.home)

    def tearDown(self):
        self.fh.cleanup()
        paths.reset()

    def test_create_edit_assign_delete(self):
        a, b = self.fh.alpha, self.fh.beta
        self.assertEqual(groups.load(), {'groups': [], 'projects': {}})
        st, work = groups.create('  Работа   и  дом ')
        self.assertEqual(st['groups'], [{'id': work, 'name': 'Работа и дом', 'collapsed': False}])
        st, games = groups.create('Игры', a)                     # the menu's «Новая группа…»: project goes in
        self.assertEqual(st['projects'], {a: games})
        groups.assign(b, work)
        groups.assign(a, work)                                   # one group per project
        self.assertEqual(groups.load()['projects'], {a: work, b: work})
        st = groups.edit(work, name='Работа', collapsed=True)
        self.assertEqual(st['groups'][0], {'id': work, 'name': 'Работа', 'collapsed': True})
        groups.assign(a, None)
        self.assertEqual(groups.load()['projects'], {b: work})
        st = groups.delete(work)                                 # its projects stay, without a group
        self.assertEqual((st['groups'], st['projects']), ([{'id': games, 'name': 'Игры', 'collapsed': False}], {}))
        with open(groups.state_file()) as f:
            self.assertEqual(json.load(f)['v'], 1)

    def test_refused(self):
        _, gid = groups.create('Работа')
        for bad in ('', '   ', 'x' * 41, None):
            with self.assertRaises(groups.GroupError) as cm:
                groups.create(bad)
            self.assertEqual(cm.exception.code, 'bad_request', bad)
        with self.assertRaises(groups.GroupError) as cm:
            groups.create('работа')                              # names differ by case only
        self.assertEqual(cm.exception.code, 'exists')
        for fn, args in ((groups.edit, ('gdeadbeef', 'x')), (groups.delete, ('gdeadbeef',)),
                         (groups.assign, (self.fh.alpha, 'gdeadbeef'))):
            with self.assertRaises(groups.GroupError) as cm:
                fn(*args)
            self.assertEqual(cm.exception.code, 'not_found')
        groups.edit(gid, name='РАБОТА')                          # its own name in another case is fine
        self.assertEqual(groups.load()['groups'][0]['name'], 'РАБОТА')

    def test_broken_file_and_gone_folders(self):
        os.makedirs(os.path.dirname(groups.state_file()), exist_ok=True)
        with open(groups.state_file(), 'w') as f:
            f.write('{not json')
        self.assertEqual(groups.load(), {'groups': [], 'projects': {}})
        with open(groups.state_file(), 'w') as f:
            json.dump({'groups': [{'id': 'g1', 'name': 'A'}, {'id': 'g1', 'name': 'dup'}, {'id': 'g2', 'name': ''}, 5],
                       'projects': {self.fh.alpha: 'g1', self.fh.beta: 'g2', '/nope': 'g1'}}, f)
        st = groups.load()
        self.assertEqual(st['groups'], [{'id': 'g1', 'name': 'A', 'collapsed': False}])
        self.assertEqual(st['projects'], {self.fh.alpha: 'g1', '/nope': 'g1'})
        groups.edit('g1', collapsed=True)                        # any save drops folders that are gone
        self.assertEqual(groups.load()['projects'], {self.fh.alpha: 'g1'})

    def test_group_follows_project_move(self):
        _, gid = groups.create('Работа', self.fh.alpha)
        new = os.path.join(self.fh.home, 'work', 'Alpha')
        projectmove.move(self.fh.alpha, new, busy_fn=lambda rs: [])
        self.assertEqual(groups.load()['projects'], {new: gid})


class GroupsProtocolTest(unittest.TestCase):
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

    def ok(self, method, params):
        r = self.ag.call(method, params)
        self.assertIn('result', r, (method, params, r))
        return r['result']

    def err(self, method, params):
        return self.ag.call(method, params)['error']['code']

    def test_groups_reach_the_project_list(self):
        a = self.fh.alpha
        n = len(self.ag.events)
        r = self.ok('group_create', {'name': 'Работа', 'path': a})
        gid = r['id']
        self.assertEqual(r['groups'], [{'id': gid, 'name': 'Работа', 'collapsed': False}])
        ev, _ = self.ag.wait_event('projects_changed', lambda d: d.get('groups') == r['groups'], since=n, timeout=10)
        self.assertEqual({p['path']: p['group'] for p in ev['full']}[a], gid)
        self.assertEqual(self.ok('list_projects', {'git': False})['groups'], r['groups'])
        n = len(self.ag.events)
        self.ok('group_edit', {'id': gid, 'collapsed': True})
        self.ag.wait_event('projects_changed', lambda d: d['groups'][0]['collapsed'], since=n, timeout=10)
        n = len(self.ag.events)
        self.ok('project_group', {'path': a, 'group': None})
        self.ag.wait_event('projects_changed', lambda d: all(p['group'] is None for p in d['full']), since=n,
                                timeout=10)
        self.assertEqual(self.ok('group_delete', {'id': gid})['groups'], [])
        # bad input
        self.assertEqual(self.err('group_create', {'name': ''}), 'bad_request')
        self.assertEqual(self.err('group_edit', {'id': '../x', 'name': 'y'}), 'bad_request')
        self.assertEqual(self.err('group_edit', {'id': 'gdeadbeef', 'name': 'y'}), 'not_found')
        self.assertEqual(self.err('project_group', {'path': a}), 'bad_request')
        self.assertEqual(self.err('project_group', {'path': '/etc', 'group': None}), 'not_found')
        self.assertEqual(self.err('group_create', {'name': 'x', 'path': os.path.join(self.fh.home, '.ssh')}),
                         'not_found')


if __name__ == '__main__':
    unittest.main()
