"""BACKLOG 20: the agent closes an earlier, hung SSH session of the same app that still holds the tunnel port.
A fake sshd session is a process whose argv[0] is "sshd: tester@notty" (bash exec -a); nothing real is signalled."""
import json
import os
import socket
import subprocess
import sys
import tempfile
import threading
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.realpath(__file__))))
from cclib import netstat, paths, tunnelhold  # noqa: E402
from tests import fixtures as fx  # noqa: E402

HERE = os.path.dirname(os.path.dirname(os.path.realpath(__file__)))

# a hung forward: listens, accepts and says nothing (closes at once, so the banner check does not wait)
HOLDER = r'''
import socket, sys, time
s = socket.socket()
s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
s.bind(('127.0.0.1', 0))
s.listen(8)
print(s.getsockname()[1], flush=True)
while True:
    c, _ = s.accept()
    c.close()
'''


def free_port():
    with socket.socket() as s:
        s.bind(('127.0.0.1', 0))
        return s.getsockname()[1]


class Holder:
    def __init__(self, argv0='sshd: tester@notty'):
        self.p = subprocess.Popen(['bash', '-c', 'exec -a "$0" "$1" -I -c "$2"', argv0, sys.executable, HOLDER],
                                  stdout=subprocess.PIPE, text=True)
        self.port = int(self.p.stdout.readline())

    def alive(self):
        return self.p.poll() is None

    def close(self):
        if self.alive():
            self.p.kill()
        self.p.wait()
        self.p.stdout.close()


class TunnelHoldTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.fh = fx.FakeHome()
        paths.reset(cls.fh.home)

    @classmethod
    def tearDownClass(cls):
        cls.fh.cleanup()
        paths.reset()

    def setUp(self):
        self.holders = []

    def tearDown(self):
        for h in self.holders:
            h.close()

    def holder(self, **kw):
        h = Holder(**kw)
        self.holders.append(h)
        return h

    def record(self, h, client='pc-app', **over):
        r = {'pid': h.p.pid, 'start': tunnelhold._stat(h.p.pid)[1], 'client': client, 'port': h.port}
        r.update(over)
        os.makedirs(os.path.dirname(tunnelhold.record_path(h.port)), exist_ok=True)
        with open(tunnelhold.record_path(h.port), 'w') as f:
            json.dump(r, f)

    def test_closes_our_own_hung_session(self):
        h = self.holder()
        self.assertTrue(tunnelhold.is_session(h.p.pid))
        self.record(h)
        r = tunnelhold.reclaim(h.port, 'pc-app', own=0)
        self.assertEqual((r['closed'], r['freed'], r['reason'], r['pid']), (True, True, 'closed', h.p.pid))
        h.p.wait(5)
        self.assertFalse(netstat.is_listening(h.port))
        self.assertFalse(os.path.exists(tunnelhold.record_path(h.port)))

    def test_leaves_alone_what_is_not_ours(self):
        h = self.holder()
        self.record(h, client='other-install')                     # another ClaudeSpace's session
        self.assertEqual(tunnelhold.reclaim(h.port, 'pc-app', own=0)['reason'], 'not_ours')
        self.record(h, start=tunnelhold._stat(h.p.pid)[1] + 1)      # the pid now belongs to another process
        self.assertEqual(tunnelhold.reclaim(h.port, 'pc-app', own=0)['reason'], 'not_ours')
        self.record(h)                                              # never the session we run in
        self.assertEqual(tunnelhold.reclaim(h.port, 'pc-app', own=h.p.pid)['reason'], 'not_ours')
        os.unlink(tunnelhold.record_path(h.port))                   # nothing on record
        self.assertEqual(tunnelhold.reclaim(h.port, 'pc-app', own=0)['reason'], 'not_ours')
        self.assertTrue(h.alive())
        plain = self.holder(argv0='python3')                        # recorded, but not an sshd session
        self.assertFalse(tunnelhold.is_session(plain.p.pid))
        self.record(plain)
        self.assertEqual(tunnelhold.reclaim(plain.port, 'pc-app', own=0)['reason'], 'not_ours')
        self.assertTrue(plain.alive())

    def test_free_port_and_working_tunnel(self):
        self.assertEqual(tunnelhold.reclaim(free_port(), 'pc-app', own=0)['reason'], 'free')
        s = socket.socket()
        s.bind(('127.0.0.1', 0))
        s.listen(4)

        def loop():
            while True:
                try:
                    c, _ = s.accept()
                except OSError:
                    return
                c.sendall(b'SSH-2.0-OpenSSH_for_Windows\r\n')
                c.close()
        threading.Thread(target=loop, daemon=True).start()
        try:
            self.assertEqual(tunnelhold.reclaim(s.getsockname()[1], 'pc-app', own=0)['reason'], 'answers')
        finally:
            s.shutdown(socket.SHUT_RDWR)
            s.close()

    def test_session_pid_and_record(self):
        """An agent under "sshd: tester@notty" (a shell in between) finds that session and records it."""
        code = ('import json, sys; sys.path.insert(0, sys.argv[1]); from cclib import paths, tunnelhold; '
                'paths.reset(sys.argv[2]); print(json.dumps([tunnelhold.session_pid(), tunnelhold.held(2299, "pc-app")]))')
        with tempfile.NamedTemporaryFile('w', suffix='.py', delete=False) as f:
            f.write(code)
        try:
            out = subprocess.run(['bash', '-c', 'exec -a "sshd: tester@notty" bash -c \'echo $$; "$0" -I "$@"; :\' "$@"',
                                  'x', sys.executable, f.name, HERE, self.fh.home],
                                 capture_output=True, text=True, timeout=30, check=True).stdout.split('\n')
        finally:
            os.unlink(f.name)
        session = int(out[0])
        pid, held = json.loads(out[1])
        self.assertEqual(pid, session)
        self.assertEqual(held, {'recorded': True})
        with open(tunnelhold.record_path(2299)) as f:
            r = json.load(f)
        self.assertEqual((r['pid'], r['client'], r['port']), (session, 'pc-app', 2299))
        self.assertEqual(os.stat(tunnelhold.record_path(2299)).st_mode & 0o777, 0o600)

    def test_agent_methods_validate(self):
        ag = fx.AgentProc(self.fh)
        try:
            ag.wait_event('hello')
            for m in ('pc_tunnel_held', 'pc_tunnel_reclaim'):
                self.assertEqual(ag.call(m, {'client': '../x'})['error']['code'], 'bad_request')
                self.assertEqual(ag.call(m, {})['error']['code'], 'bad_request')
            r = ag.call('pc_tunnel_reclaim', {'port': free_port(), 'client': 'pc-app'})['result']
            self.assertEqual(r['reason'], 'free')
        finally:
            ag.close()


if __name__ == '__main__':
    unittest.main()
