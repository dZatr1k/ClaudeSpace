// BACKLOG 27: what the tabs of the strip are called when several of them show chats of one project.
import { describe, expect, it } from 'vitest';
import type { Chat, Session, Tab } from '../../src/shared/model';
import { describeTab, tabDetails } from '../../src/renderer/lib/tabInfo';

const row = (title: string, chatTitle: string | null, session: string | null) => ({
  title,
  chatTitle,
  session,
});

describe('tabDetails', () => {
  it('a name of its own needs no detail', () => {
    expect(tabDetails([row('Alpha', 'Fix', 'Alpha'), row('Beta', 'Docs', 'Beta')])).toEqual([null, null]);
  });

  it('chats of one project are told apart by the chat title', () => {
    expect(tabDetails([row('Alpha', 'Fix', 'Alpha'), row('Alpha', 'Docs', 'Alpha-2')])).toEqual([
      'Fix',
      'Docs',
    ]);
  });

  it('without a title, or with the same title twice: by the session name', () => {
    expect(tabDetails([row('Alpha', null, 'Alpha'), row('Alpha', null, 'Alpha-2')])).toEqual([
      null, // the session is called like the project: nothing to add
      'Alpha-2',
    ]);
    expect(tabDetails([row('Alpha', 'Fix', 'one'), row('Alpha', 'Fix', 'two')])).toEqual(['one', 'two']);
  });

  it('shell tabs have neither', () => {
    expect(tabDetails([row('shell ~', null, null), row('shell ~', null, null)])).toEqual([null, null]);
  });
});

describe('describeTab', () => {
  const tab = (extra: Partial<Tab> = {}): Tab => ({
    id: 't1',
    kind: 'tmux',
    session: 'Alpha-2',
    chatId: null,
    cwd: '/w/Alpha',
    title: 'Alpha-2',
    term: 'live',
    ...extra,
  });
  const session = {
    name: 'Alpha-2',
    path: '/w/Alpha',
    claude: [{ chatId: 'c1', status: 'waiting' }],
  } as unknown as Session;
  const data = {
    sessions: [session],
    chats: { c1: { id: 'c1', project: '/w/Alpha', title: 'Fix' } as Chat },
    accounts: null,
    online: true,
  };

  it('a Claude tab is called after the project and carries the chat title and status', () => {
    expect(describeTab(tab(), data)).toMatchObject({ title: 'Alpha', chatTitle: 'Fix', status: 'waiting' });
  });

  it('offline and ended win over the session status', () => {
    expect(describeTab(tab(), { ...data, online: false }).status).toBe('offline');
    expect(describeTab(tab({ term: 'ended' }), data).status).toBe('error');
  });

  it('a session the agent does not list: the tab keeps its own title, no status', () => {
    expect(describeTab(tab(), { ...data, sessions: [] })).toMatchObject({ title: 'Alpha-2', status: 'none' });
  });
});
