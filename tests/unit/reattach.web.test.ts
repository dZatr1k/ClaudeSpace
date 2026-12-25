// Tabs after a lost connection: which ones open again by themselves, and answers that arrive late.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Session, Tab } from '@shared/model';

vi.mock('@xterm/xterm', () => ({
  Terminal: class {
    cols = 80;
    rows = 24;
    unicode = {};
    options = {};
    loadAddon() {}
    onData() {}
    onBinary() {}
    onResize() {}
    reset() {}
    focus() {}
  },
}));
const addon = class {};
vi.mock('@xterm/addon-fit', () => ({ FitAddon: addon }));
vi.mock('@xterm/addon-search', () => ({ SearchAddon: addon }));
vi.mock('@xterm/addon-unicode11', () => ({ Unicode11Addon: addon }));
vi.mock('@xterm/addon-web-links', () => ({ WebLinksAddon: addon }));
vi.mock('@xterm/addon-webgl', () => ({ WebglAddon: addon }));
vi.mock('@xterm/addon-clipboard', () => ({ ClipboardAddon: addon }));

type Answer = { ok: boolean; error?: string };
const opens: { tabId: string; answer: (a: Answer) => void }[] = [];
(globalThis as unknown as { window: unknown }).window = {
  cs: {
    invoke: (channel: string, a: { tabId: string }) =>
      channel === 'term.open'
        ? new Promise<Answer>((r) => opens.push({ tabId: a.tabId, answer: r }))
        : Promise.resolve(undefined),
    on: () => () => undefined,
    platform: 'linux',
  },
};

const { createHandle, openChannel, wireTerminals } =
  await import('../../src/renderer/components/Terminal/controller');
const { useConn } = await import('../../src/renderer/stores/conn');
const { useData } = await import('../../src/renderer/stores/data');
const { useTabs } = await import('../../src/renderer/stores/tabs');

const session = (name: string) => ({ name, claude: [] }) as unknown as Session;
const tick = () => new Promise((r) => setTimeout(r, 0));
const term = (id: string) => useTabs.getState().tabs.find((x) => x.id === id)?.term;
const offline = () => useConn.setState({ state: { kind: 'offline' } as never });
const online = (sessions = ['alpha']) => {
  useConn.setState({ state: { kind: 'online' } as never });
  useData.getState().apply('active_changed', { sessions: sessions.map(session) });
};
let n = 0;
function newTab(kind: Tab['kind'] = 'tmux'): string {
  const id = `t${++n}`;
  const tab: Tab = {
    id,
    kind,
    session: kind === 'tmux' ? 'alpha' : null,
    chatId: null,
    cwd: '/x',
    title: 'alpha',
    term: 'connecting',
  };
  createHandle(tab);
  useTabs.setState({ tabs: [tab], activeId: null });
  return id;
}

describe('tabs after a lost connection', () => {
  beforeEach(() => {
    wireTerminals();
    opens.length = 0;
    useTabs.setState({ tabs: [], activeId: null });
    offline();
    online();
  });

  it('a session tab that failed to open is tried again with the next connection, once', async () => {
    const id = newTab();
    void openChannel(id);
    opens[0]!.answer({ ok: false, error: 'Channel open failure' });
    await tick();
    expect([term(id), opens.length]).toEqual(['error', 1]); // no retries of its own while online
    offline();
    expect(term(id)).toBe('error'); // the reason stays readable
    online();
    expect([term(id), opens.length]).toEqual(['connecting', 2]);
    opens[1]!.answer({ ok: true });
    await tick();
    expect(term(id)).toBe('live');
  });

  it('a session that is gone by then is shown as ended', async () => {
    const id = newTab();
    void openChannel(id);
    opens[0]!.answer({ ok: false, error: 'x' });
    await tick();
    offline();
    online([]);
    expect([term(id), opens.length]).toEqual(['ended', 1]);
  });

  it('a connection lost while the tab was opening is «no connection», not an error', async () => {
    const id = newTab();
    void openChannel(id);
    offline();
    opens[0]!.answer({ ok: false, error: 'нет связи с VM' });
    await tick();
    expect(term(id)).toBe('offline');
    online();
    expect([term(id), opens.length]).toEqual(['connecting', 2]);
  });

  it('an answer of the old connection that comes after the new one is up opens the tab again', async () => {
    for (const late of [{ ok: false, error: 'x' }, { ok: true }]) {
      opens.length = 0;
      const id = newTab();
      void openChannel(id);
      offline();
      online(); // still waiting for the first answer
      expect(opens).toHaveLength(1);
      opens[0]!.answer(late);
      await tick();
      expect([term(id), opens.length]).toEqual(['connecting', 2]);
      opens[1]!.answer({ ok: true });
      await tick();
      expect([term(id), opens.length]).toEqual(['live', 2]);
    }
  });

  it('other tabs with an error wait for the user: their command may not be safe to repeat', async () => {
    const id = newTab('clone');
    void openChannel(id);
    opens[0]!.answer({ ok: false, error: 'x' });
    await tick();
    offline();
    online();
    expect([term(id), opens.length]).toEqual(['error', 1]);
  });
});
