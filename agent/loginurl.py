#!/usr/bin/env -S python3 -I
"""ClaudeSpace's $BROWSER for `claude auth login` (BACKLOG 23): keeps the link, opens nothing.

`claude auth login` hands $BROWSER a sign-in link whose page sends the code back to Claude Code itself, through a
server on localhost of the VM. The agent starts the login with BROWSER set to this script and CSAGENT_LOGIN_URL_FILE
set to a file in its private run folder; we write the link there. When the user asks for it, the agent opens that
link in a browser on the VM's desktop (the RDP session) and the login ends by itself after «Authorize»
(cclib/accounts.py, open_on_desktop). Exit 0 either way: Claude Code then prints its own link as well.
Stdlib only, no imports from the agent.
"""
import os
import sys

MAX_URL = 4096


def main(argv):
    path = os.environ.get('CSAGENT_LOGIN_URL_FILE')
    if not path or len(argv) < 2:
        return 0
    url = argv[1]
    if len(url) > MAX_URL or any(ch <= ' ' or ch == '\x7f' for ch in url):
        return 0
    try:
        fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC | getattr(os, 'O_NOFOLLOW', 0), 0o600)
        with os.fdopen(fd, 'w', encoding='utf-8') as f:
            f.write(url)
    except OSError:
        pass
    return 0


if __name__ == '__main__':
    sys.exit(main(sys.argv))
