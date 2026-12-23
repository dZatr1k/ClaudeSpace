// sshd allows a limited number of sessions per connection (MaxSessions, 10 by default). Every terminal tab, the agent
// and SFTP take one each, so with nine tabs an image could not be sent: "(SSH) Channel open failure: open failed".
// Same in-process server as ssh.test.ts, with a limit of three.
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { uploadImage } from '../../src/main/attach';
import { connectSsh } from '../../src/main/transport/ssh';
import type { SshTransport } from '../../src/main/transport/ssh';
import type { ExecChannel } from '../../src/main/transport/types';
import { execCollect } from '../../src/main/transport/types';
import { waitFor } from './helpers';
import { genKey, startServer } from './sshServer';
import type { TestServer } from './sshServer';

const LIMIT = 3;
const key = genKey();
const png = (n: number) => Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, n]);

let home: string;
let server: TestServer;
let t: SshTransport;
let hostKeys: string[];

const connect = () =>
  connectSsh({
    host: '127.0.0.1',
    port: server.port,
    username: 'tester',
    privateKey: key.private,
    hostVerifier: (blob: Buffer) => {
      hostKeys.push(blob.toString('base64'));
      return true;
    },
  });

/** a terminal tab: a channel that stays open */
const tab = () => t.exec('cat', { pty: { cols: 80, rows: 24 } });
const echoes = async (ch: ExecChannel, text: string) => {
  let out = '';
  ch.on('data', (b: Buffer) => (out += b.toString('utf8')));
  ch.write(`${text}\n`);
  await waitFor(() => out.includes(text), 5000, `echo of ${text}`);
};

beforeEach(async () => {
  home = mkdtempSync(join(tmpdir(), 'cs-sessions-'));
  hostKeys = [];
  server = await startServer({ home, allowedPublic: key.public, maxSessions: LIMIT });
  t = await connect();
});

afterEach(async () => {
  t?.close();
  await server?.close();
  rmSync(home, { recursive: true, force: true });
});

describe('more channels than one SSH connection may hold', () => {
  it('sends an image while the terminal tabs hold every session', async () => {
    for (let i = 0; i < LIMIT; i++) await tab();
    expect(server.sessions()).toEqual([LIMIT]);
    for (const n of [1, 2, 3]) {
      const r = await uploadImage(t, png(n));
      expect(r).toMatchObject({ ok: true });
      expect(readFileSync((r as { path: string }).path)).toEqual(png(n));
    }
    // one more connection is enough for all uploads
    expect(server.sessions()).toHaveLength(2);
  });

  it('tabs restored all at once share the extra connections, and each one works', async () => {
    const tabs = await Promise.all(Array.from({ length: LIMIT * 2 + 1 }, tab));
    expect(server.sessions()).toEqual([LIMIT, LIMIT, 1]);
    await Promise.all(tabs.map((ch, i) => echoes(ch, `tab-${i}`)));
  });

  it('goes back to the first connection when a tab there is closed', async () => {
    const first = await tab();
    await tab();
    await tab();
    await tab();
    expect(server.sessions()).toEqual([LIMIT, 1]);
    const closed = new Promise((r) => first.on('close', r));
    first.close();
    await closed;
    await waitFor(() => server.sessions()[0] === LIMIT - 1, 5000, 'a free session');
    await tab();
    expect(server.sessions()).toEqual([LIMIT, 1]);
  });

  it('does not ask about the host key again: an extra connection must show the same one', async () => {
    for (let i = 0; i < LIMIT + 1; i++) await tab();
    expect(server.sessions()).toHaveLength(2);
    expect(hostKeys).toHaveLength(1);
  });

  it('refuses an extra connection to a server with another host key', async () => {
    for (let i = 0; i < LIMIT; i++) await tab();
    const port = server.port;
    // the old connection lives on, but the port now belongs to another server
    const old = server;
    await old.stopListening();
    server = await startServer({ home, allowedPublic: key.public, port });
    await expect(tab()).rejects.toThrow();
    expect(server.execs).toEqual([]);
    await old.close();
  });

  it('is lost as a whole when an extra connection with open tabs drops', async () => {
    for (let i = 0; i < LIMIT + 1; i++) await tab();
    let lost = 0;
    t.on('close', () => lost++);
    server.dropClient(1);
    await waitFor(() => lost > 0, 5000, 'close event');
    await waitFor(() => server.sessions().length === 0, 5000, 'every connection closed');
    expect(lost).toBe(1);
    await expect(tab()).rejects.toThrow('нет соединения');
  });

  it('survives the loss of an extra connection nobody uses', async () => {
    const tabs = [];
    for (let i = 0; i < LIMIT; i++) tabs.push(await tab());
    expect((await execCollect(t, 'echo one')).stdout).toBe('one\n');
    await waitFor(() => server.sessions()[1] === 0, 5000, 'idle extra connection');
    let lost = 0;
    t.on('close', () => lost++);
    server.dropClient(1);
    await waitFor(() => server.sessions().length === 1, 5000, 'drop');
    expect((await execCollect(t, 'echo two')).stdout).toBe('two\n');
    expect(lost).toBe(0);
    await echoes(tabs[0] as ExecChannel, 'still here');
  });

  it('closes the extra connections together with the first one', async () => {
    for (let i = 0; i < LIMIT + 1; i++) await tab();
    t.close();
    await waitFor(() => server.sessions().length === 0, 5000, 'every connection closed');
  });
});
