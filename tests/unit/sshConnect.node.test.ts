// connectSsh against servers that drop the TCP connection before the SSH banner. ssh2 then emits 'error' twice
// (the socket error or the ready timeout, then "Connection lost before handshake" on close); the second one used to
// have no listener and crashed the main process with Electron's "A JavaScript error occurred" dialog.
import { createServer } from 'node:net';
import type { Server, Socket } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { connectSsh, SshConnectError } from '../../src/main/transport/ssh';

let server: Server | null = null;
const sockets: Socket[] = [];

function listen(onSocket: (s: Socket) => void): Promise<number> {
  return new Promise((resolve) => {
    server = createServer((s) => {
      sockets.push(s);
      onSocket(s);
    });
    server.listen(0, '127.0.0.1', () => {
      const a = server?.address();
      resolve(typeof a === 'object' && a ? a.port : 0);
    });
  });
}

function catchUncaught(): { errors: Error[]; stop: () => void } {
  const errors: Error[] = [];
  const on = (e: Error) => errors.push(e);
  process.on('uncaughtException', on);
  return { errors, stop: () => process.off('uncaughtException', on) };
}

const settle = () => new Promise((r) => setTimeout(r, 200));

afterEach(async () => {
  for (const s of sockets.splice(0)) s.destroy();
  await new Promise<void>((r) => (server ? server.close(() => r()) : r()));
  server = null;
});

describe('connectSsh before the handshake', () => {
  it('a connection reset rejects once and throws nothing later', async () => {
    const port = await listen((s) => s.resetAndDestroy());
    const u = catchUncaught();
    try {
      const err = await connectSsh({ host: '127.0.0.1', port, username: 'x' }).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(SshConnectError);
      expect((err as SshConnectError).kind).toBe('network');
      await settle();
      expect(u.errors.map((e) => e.message)).toEqual([]);
    } finally {
      u.stop();
    }
  });

  it('a server that never sends a banner times out once and throws nothing later', async () => {
    const port = await listen(() => undefined);
    const u = catchUncaught();
    try {
      const err = await connectSsh({ host: '127.0.0.1', port, username: 'x', readyTimeout: 300 }).catch(
        (e: unknown) => e,
      );
      expect(err).toBeInstanceOf(SshConnectError);
      await settle();
      expect(u.errors.map((e) => e.message)).toEqual([]);
    } finally {
      u.stop();
    }
  });
});
