"""Which of a project's chats gives the project its status and the session it opens."""
import itertools
import os
import sys
import types
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import csagent  # noqa: E402

DIR = '/p/alpha'


def pick(statuses, tmux_only=()):
    """(session, status) of the project whose chats have these statuses, in this order."""
    info = {s: {'session': f's-{s}', 'status': s} for s in statuses}
    agent = types.SimpleNamespace(tsess=[{'name': n, 'path': DIR} for n in tmux_only], open_info=lambda: info)
    return csagent.Agent.live_by_project(agent, [{'sid': s, 'cwd': DIR} for s in statuses]).get(DIR)


class ProjectStatusTest(unittest.TestCase):
    def test_most_important_chat_wins_in_any_order(self):
        order = ['waiting', 'busy', 'shell', 'idle', 'something-new']
        for n in range(1, len(order) + 1):
            for sub in itertools.combinations(order, n):
                for perm in itertools.permutations(sub):
                    self.assertEqual(pick(perm), (f's-{sub[0]}', sub[0]), perm)

    def test_a_chat_beats_a_session_without_claude(self):
        self.assertEqual(pick(['idle'], tmux_only=['shell-1']), ('s-idle', 'idle'))
        self.assertEqual(pick([], tmux_only=['shell-1', 'shell-2']), ('shell-1', None))


if __name__ == '__main__':
    unittest.main()
