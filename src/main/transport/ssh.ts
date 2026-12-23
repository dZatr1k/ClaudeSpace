// ssh2 transport: many channels (agent exec, terminal PTYs, SFTP) over one connection, plus extra connections when
// sshd refuses to open more channels on it.
import { EventEmitter } from 'node:events';
import { createWriteStream } from 'node:fs';
import type { Socket } from 'node:net';
import { Client } from 'ssh2';
import type { ClientChannel, ConnectConfig, SFTPWrapper, SyncHostVerifier, TcpConnectionDetails } from 'ssh2';
import type { Duplex } from 'node:stream';
import type { ExecChannel, ExecOptions, IncomingTcp, RemoteListener, Transport } from './types';

type ChannelEvent = 'data' | 'stderr' | 'close';
const CHANNEL_EVENTS: readonly ChannelEvent[] = ['data', 'stderr', 'close'];

/**
 * Callers get the channel via `await t.exec()` and subscribe a tick later; output that arrives in between
 * (common on a fast link: the first chunks come with CHANNEL_SUCCESS) must not be lost. Events are queued
 * per name until the first listener for that name is attached, then replayed in arrival order.
 */
export class SshChannel extends EventEmitter implements ExecChannel {
  private closed = false;
  private code: number | null = null;
  private signal: string | null = null;
  private readonly live = new Set<ChannelEvent>();
  private readonly pending: { ev: ChannelEvent; args: unknown[] }[] = [];
  private flushScheduled = false;

  constructor(private readonly ch: ClientChannel) {
    super();
    this.on('newListener', (ev: string | symbol) => {
      if (!CHANNEL_EVENTS.includes(ev as ChannelEvent) || this.live.has(ev as ChannelEvent)) return;
      this.live.add(ev as ChannelEvent);
      this.scheduleFlush(); // newListener fires before the listener is added
    });
    ch.on('data', (b: Buffer) => this.out('data', b));
    ch.stderr.on('data', (b: Buffer) => this.out('stderr', b));
    ch.on('exit', (code: number | null, signal?: string) => {
      this.code = typeof code === 'number' ? code : null;
      this.signal = signal ?? null;
    });
    ch.on('close', () => this.finish());
    ch.on('error', () => this.finish());
  }

  private out(ev: ChannelEvent, ...args: unknown[]) {
    // keep arrival order: while a deliverable event is still queued (flush pending), queue behind it
    const queuedLive = this.pending.some((p) => this.live.has(p.ev));
    if (this.live.has(ev) && !queuedLive) this.emit(ev, ...args);
    else this.pending.push({ ev, args });
  }

  private scheduleFlush() {
    if (this.flushScheduled) return;
    this.flushScheduled = true;
    queueMicrotask(() => {
      this.flushScheduled = false;
      // deliver everything that now has a listener, in arrival order; events nobody listens to stay queued
      const keep: typeof this.pending = [];
      for (const p of this.pending.splice(0)) {
        if (this.live.has(p.ev)) this.emit(p.ev, ...p.args);
        else keep.push(p);
      }
      this.pending.push(...keep);
    });
  }

  private finish() {
    if (this.closed) return;
    this.closed = true;
    this.out('close', this.code, this.signal);
  }
  write(data: Buffer | string): boolean {
    if (this.closed) return false;
    return this.ch.write(data);
  }
  end(): void {
    if (!this.closed) this.ch.end();
  }
  close(): void {
    if (!this.closed) this.ch.close();
  }
  setWindow(rows: number, cols: number): void {
    if (!this.closed) this.ch.setWindow(rows, cols, 0, 0);
  }
  pause(): void {
    this.ch.pause();
  }
  resume(): void {
    this.ch.resume();
  }
}

/** connections of one transport, the first included: with sshd's default of 10 sessions each that is 80 channels */
const MAX_LINKS = 8;

/** one SSH connection and its session channels */
interface Link {
  client: Client;
  /** channels open or being opened: a refusal can arrive before the earlier channels are confirmed */
  open: number;
  /** sshd refused one more session here (MaxSessions); cleared when a channel closes */
  full: boolean;
}

type ChannelCallback<T> = (err: Error | undefined, ch: T) => void;

/** the server answered "no" to a channel request; a lost connection has no numeric reason */
const isRefused = (e: unknown) => typeof (e as { reason?: unknown }).reason === 'number';

/**
 * sshd allows a limited number of sessions per connection (MaxSessions, 10 by default), and every terminal tab, the
 * agent and SFTP take one each. When the first connection is full, sessions go to an extra one, opened on demand by
 * `connectExtra`. Port forwarding does not count as a session and stays on the first connection. For the callers it
 * is one transport: losing any connection that carries channels loses the whole, and the app reconnects as usual.
 */
export class SshTransport extends EventEmitter implements Transport {
  readonly kind = 'ssh' as const;
  private readonly links: Link[];
  private addingLink: Promise<Link> | null = null;
  private sftpP: Promise<SFTPWrapper> | null = null;
  private closed = false;
  /** 'addr:port' -> handler of incoming forwarded connections (forwardIn) */
  private readonly forwards = new Map<string, (c: IncomingTcp) => void>();

  constructor(
    private readonly client: Client,
    private readonly connectExtra: () => Promise<Client>,
  ) {
    super();
    this.links = [{ client, open: 0, full: false }];
    client.on('close', () => this.onClose());
    client.on('error', (e) => this.onClose(e));
    client.on('tcp connection', (info: TcpConnectionDetails, accept, reject) => {
      const h = this.forwards.get(`${info.destIP}:${info.destPort}`);
      if (!h) return reject();
      h({ srcIP: info.srcIP, srcPort: info.srcPort, accept: () => accept() as Duplex, reject });
    });
  }

  forwardIn(bindAddr: string, port: number, onConnection: (c: IncomingTcp) => void): Promise<RemoteListener> {
    return new Promise((resolve, reject) => {
      if (this.closed) return reject(new Error('нет соединения'));
      this.client.forwardIn(bindAddr, port, (err, bound) => {
        if (err) return reject(err);
        const real = bound || port;
        const key = `${bindAddr}:${real}`;
        this.forwards.set(key, onConnection);
        resolve({
          port: real,
          close: () =>
            new Promise<void>((res) => {
              this.forwards.delete(key);
              if (this.closed) return res();
              try {
                this.client.unforwardIn(bindAddr, real, () => res());
              } catch {
                res();
              }
            }),
        });
      });
    });
  }

  forwardOut(srcAddr: string, srcPort: number, dstAddr: string, dstPort: number): Promise<Duplex> {
    return new Promise((resolve, reject) => {
      if (this.closed) return reject(new Error('нет соединения'));
      this.client.forwardOut(srcAddr, srcPort, dstAddr, dstPort, (err, ch) =>
        err ? reject(err) : resolve(ch as Duplex),
      );
    });
  }

  private onClose(err?: Error) {
    if (this.closed) return;
    this.closed = true;
    this.close(); // the other connections
    this.emit('close', err);
  }

  /** an extra connection; simultaneous callers (tabs restored at start) share the one being opened */
  private addLink(): Promise<Link> {
    this.addingLink ??= this.connectExtra()
      .then((client) => {
        if (this.closed) {
          client.end();
          throw new Error('нет соединения');
        }
        const link: Link = { client, open: 0, full: false };
        this.links.push(link);
        const gone = (e?: Error) => {
          const i = this.links.indexOf(link);
          if (i < 0) return;
          this.links.splice(i, 1);
          if (link.open > 0) this.onClose(e);
        };
        client.on('close', () => gone());
        client.on('error', gone);
        return link;
      })
      .finally(() => (this.addingLink = null));
    return this.addingLink;
  }

  /** open a session channel on the first connection that has room for it */
  private async session<T extends NodeJS.EventEmitter>(
    open: (c: Client, cb: ChannelCallback<T>) => void,
  ): Promise<T> {
    for (;;) {
      if (this.closed) throw new Error('нет соединения');
      const link =
        this.links.find((l) => !l.full) ??
        (this.links.length < MAX_LINKS ? await this.addLink() : (this.links[0] as Link));
      link.open++;
      try {
        return await new Promise<T>((resolve, reject) =>
          open(link.client, (err, ch) => {
            if (err) return reject(err);
            ch.once('close', () => {
              link.open--;
              link.full = false;
            });
            resolve(ch);
          }),
        );
      } catch (e) {
        link.open--;
        // refused with nothing open: the limit is not the reason, another connection would not help
        if (!isRefused(e) || link.open === 0) throw e;
        link.full = true;
        if (this.links.length >= MAX_LINKS && this.links.every((l) => l.full)) throw e;
      }
    }
  }

  async exec(cmd: string, opts: ExecOptions = {}): Promise<ExecChannel> {
    const o = opts.pty
      ? { pty: { term: opts.pty.term ?? 'xterm-256color', cols: opts.pty.cols, rows: opts.pty.rows } }
      : {};
    // wrapped inside the callback: output can follow in the same packet, SshChannel must be listening by then
    let wrapped: SshChannel | null = null;
    await this.session<ClientChannel>((c, cb) =>
      c.exec(cmd, o, (err, ch) => {
        if (!err) wrapped = new SshChannel(ch);
        cb(err, ch);
      }),
    );
    return wrapped as unknown as SshChannel;
  }

  private sftp(): Promise<SFTPWrapper> {
    if (!this.sftpP) {
      const p = this.session<SFTPWrapper>((c, cb) => c.sftp(cb));
      const forget = () => {
        if (this.sftpP === p) this.sftpP = null;
      };
      this.sftpP = p;
      p.then((s) => s.once('close', forget), forget);
    }
    return this.sftpP;
  }

  async writeFile(path: string, data: Buffer, mode: number): Promise<void> {
    const s = await this.sftp();
    await new Promise<void>((resolve, reject) =>
      s.writeFile(path, data, { mode }, (e) => (e ? reject(e) : resolve())),
    );
    await new Promise<void>((resolve, reject) => s.chmod(path, mode, (e) => (e ? reject(e) : resolve())));
  }

  async download(remotePath: string, localPath: string): Promise<void> {
    const s = await this.sftp();
    await new Promise<void>((resolve, reject) => {
      const src = s.createReadStream(remotePath);
      const dst = createWriteStream(localPath);
      src.on('error', (e: Error) => {
        dst.destroy();
        reject(e);
      });
      dst.on('error', reject);
      dst.on('finish', () => resolve());
      src.pipe(dst);
    });
  }

  close(): void {
    for (const l of this.links) l.client.end();
  }

  private sock(): Socket | null {
    return ((this.client as unknown as { _sock?: Socket })._sock ?? null) as Socket | null;
  }

  debugDrop(): void {
    this.sock()?.destroy();
  }

  debugFreeze(): void {
    this.sock()?.pause();
  }
}

export type SshErrorKind = 'auth-rejected' | 'hostkey' | 'network' | 'timeout' | 'other';

export class SshConnectError extends Error {
  constructor(
    readonly kind: SshErrorKind,
    message: string,
  ) {
    super(message);
  }
}

export function classifySshError(e: Error & { level?: string; code?: string }): SshErrorKind {
  if (e.level === 'client-authentication') return 'auth-rejected';
  if (e.level === 'client-timeout') return 'timeout';
  if (/host key|hostkey|verification failed/i.test(e.message)) return 'hostkey';
  if (
    e.code &&
    /^(ECONNREFUSED|ENOTFOUND|EHOSTUNREACH|ENETUNREACH|ETIMEDOUT|ECONNRESET|EAI_AGAIN|EPIPE)$/.test(e.code)
  )
    return 'network';
  if (e.level === 'client-socket') return 'network';
  return 'other';
}

function connectClient(cfg: ConnectConfig): Promise<Client> {
  return new Promise((resolve, reject) => {
    const c = new Client();
    let settled = false;
    c.once('ready', () => {
      settled = true;
      resolve(c);
    });
    // `on`, not `once`: before the handshake ssh2 can emit 'error' twice (socket error or ready timeout, then
    // "Connection lost before handshake" on close). An unheard second one crashes the main process.
    c.on('error', (e: Error & { level?: string; code?: string }) => {
      if (settled) return;
      settled = true;
      c.destroy(); // no half-open socket left after an auth or protocol error
      reject(new SshConnectError(classifySshError(e), e.message));
    });
    c.connect(cfg);
  });
}

export async function connectSsh(cfg: ConnectConfig): Promise<SshTransport> {
  // cfg.hostVerifier checks known_hosts and may ask the user; an extra connection must show the very key it accepted
  const verify = cfg.hostVerifier as SyncHostVerifier | undefined;
  let hostKey: Buffer | null = null;
  const client = await connectClient({
    ...cfg,
    hostVerifier: (blob: Buffer) => {
      if (verify && !verify(blob)) return false;
      hostKey = Buffer.from(blob);
      return true;
    },
  });
  return new SshTransport(client, () => {
    cfg.debug?.('no more sessions on this connection, opening an extra one');
    return connectClient({ ...cfg, hostVerifier: (blob: Buffer) => !!hostKey?.equals(blob) });
  });
}
