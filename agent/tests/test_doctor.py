"""cclib.doctor: when the compatibility check calls a field unreadable."""
import os
import sys
import unittest
from unittest import mock

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.realpath(__file__))))
from cclib import doctor  # noqa: E402

FULL = dict(sessionId=5, cwd=5, timestamp=5, user=3, title=1, gitBranch=5, cost=1)


def chat(sid, **missing):
    return {'sid': sid, 'size': 100 * 1024, 'mtime': int(sid), 'found': {**FULL, **missing}}


class DoctorTest(unittest.TestCase):
    def evaluate(self, cs, n):
        with mock.patch.object(doctor.chats, 'load_index', return_value=cs), \
                mock.patch.object(doctor.sessions, 'live', return_value=[]), \
                mock.patch.object(doctor, 'check_registry', return_value=(0, set())):
            return doctor.evaluate(n)

    def test_one_chat_without_prompts_out_of_two_is_ok(self):
        # e.g. a chat started with /clear: no typed prompt, the format is fine
        level, probs, _ = self.evaluate([chat('2', user=0), chat('1')], 2)
        self.assertEqual((level, probs), ('ok', []))

    def test_majority_missing_is_an_error(self):
        level, probs, _ = self.evaluate([chat('2', user=0), chat('1', user=0)], 2)
        self.assertEqual(level, 'error')
        self.assertEqual(probs, ['не читается: текст запросов'])
        level, _, _ = self.evaluate([chat(str(i), user=0 if i < 3 else 1) for i in range(5)], 5)
        self.assertEqual(level, 'error')
        level, _, _ = self.evaluate([chat(str(i), user=0 if i < 2 else 1) for i in range(5)], 5)
        self.assertEqual(level, 'ok')

    def quick(self, comp, cs):
        saved = []
        with mock.patch.object(doctor.chats, 'load_index', return_value=cs), \
                mock.patch.object(doctor.sessions, 'live', return_value=[]), \
                mock.patch.object(doctor, 'check_registry', return_value=(0, set())), \
                mock.patch.object(doctor, 'claude_version', return_value='2.0.0'), \
                mock.patch.object(doctor, 'load_compat', return_value=comp), \
                mock.patch.object(doctor, 'write_log'), \
                mock.patch.object(doctor, 'save_compat', side_effect=saved.append):
            return doctor.quick()['level'], saved

    def test_verdict_of_older_rules_is_checked_again(self):
        old = {'version': '2.0.0', 'level': 'error', 'problems': ['не читается: текст запросов']}
        level, saved = self.quick(old, [chat('2'), chat('1')])
        self.assertEqual(level, 'ok')
        self.assertEqual([(s['level'], s['rules'], s['known_good']) for s in saved], [('ok', doctor.RULES, '2.0.0')])
        # the same rules and version: the saved verdict stands, nothing is written
        level, saved = self.quick({**old, 'rules': doctor.RULES}, [chat('2'), chat('1')])
        self.assertEqual((level, saved), ('error', []))


if __name__ == '__main__':
    unittest.main()
