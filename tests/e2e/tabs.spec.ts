/// <reference lib="dom" />
// BACKLOG 27: many open tabs. The tabs have a row of their own, the active one is always in view, «+» and the list
// of tabs do not scroll away, and the list says how many tabs did not fit. Same setup as smoke.spec.ts.
import { _electron as electron, expect, test } from '@playwright/test';
import type { ElectronApplication, Page } from '@playwright/test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ROOT, TMUX_SOCKET, killTmux, makeFakeHome, tmux } from '../integration/helpers';
import type { FakeHome } from '../integration/helpers';
import type {} from '../../src/preload/api';

const SHOTS = join(ROOT, 'docs', 'screenshots');
// made-up session names: the screenshots are public
const NAMES = [
  'web-shop',
  'web-shop-2',
  'landing',
  'telegram-bot',
  'analytics-dashboard',
  'infra',
  'mobile-client',
  'docs-site',
  'video-pipeline',
  'parser',
  'design-system',
  'billing',
  'auth-service',
  'research',
];
let fh: FakeHome;
let ud: string;
let app: ElectronApplication | null = null;

/** Claude Code «runs» in the session's pane: its registry entry, as in smoke.spec.ts */
function registerClaude(session: string, chatId: string, cwd: string, status: string) {
  const [pane, pid] = tmux('list-panes', '-t', `=${session}`, '-F', '#{pane_id} #{pane_pid}')
    .trim()
    .split(' ');
  const procStart = readFileSync(`/proc/${pid}/stat`, 'utf8').split(')').pop()?.trim().split(' ')[19];
  writeFileSync(
    join(fh.home, '.claude', 'sessions', `${pid}.json`),
    JSON.stringify({
      pid: Number(pid),
      sessionId: chatId,
      cwd,
      procStart,
      status,
      statusUpdatedAt: Date.now(),
      tmux: `${session}:@1.${pane}`,
    }),
  );
}

test.beforeAll(() => {
  test.skip(!process.env.DISPLAY, 'needs an X display');
  killTmux();
  fh = makeFakeHome();
  ud = mkdtempSync(join(tmpdir(), 'cs-e2e-tabs-'));
  mkdirSync(SHOTS, { recursive: true });
  // a bare shell with a neutral prompt: no real user or host name on the screenshots
  for (const n of NAMES)
    tmux('new-session', '-d', '-s', n, '-c', fh.alpha, "env PS1='vm:~$ ' bash --norc --noprofile");
  tmux('set', '-g', 'status', 'off');
  registerClaude('web-shop', '11111111-1111-4111-8111-111111111111', fh.alpha, 'busy');
  registerClaude('web-shop-2', '22222222-2222-4222-8222-222222222222', fh.alpha, 'shell');
  registerClaude('research', '33333333-3333-4333-8333-333333333333', fh.beta, 'waiting');
  writeFileSync(
    join(ud, 'settings.json'),
    JSON.stringify({ connection: { mode: 'local', tmuxSocket: TMUX_SOCKET }, appearance: { theme: 'dark' } }),
  );
  writeFileSync(
    join(ud, 'workspace.json'),
    JSON.stringify({
      version: 1,
      tabs: NAMES.map((n, i) => ({
        id: `t${i}`,
        kind: 'tmux',
        session: n,
        chatId: null,
        cwd: fh.alpha,
        title: n,
        term: 'connecting',
      })),
      activeTabId: 't0',
      layout: {
        sidebarWidth: 280,
        sidebarOpen: true,
        rightWidth: 360,
        rightOpen: true,
        rightTab: 'info',
        sidebarTab: 'projects',
      },
      window: null,
    }),
  );
});

test.afterAll(async () => {
  await app?.close().catch(() => undefined);
  killTmux();
  fh?.cleanup();
  if (ud) rmSync(ud, { recursive: true, force: true });
});

/** ids of the tabs that are on screen in full, in order */
const inView = (win: Page) =>
  win.evaluate(() => {
    const strip = document.querySelector('[data-testid="tab-row"] [role="tablist"]')!;
    const box = strip.getBoundingClientRect();
    return [...strip.querySelectorAll<HTMLElement>('[data-tab-id]')]
      .filter((x) => {
        const r = x.getBoundingClientRect();
        return r.left >= box.left - 1 && r.right <= box.right + 1;
      })
      .map((x) => x.dataset.tab);
  });

test('many tabs: own row, active tab in view, pinned buttons, list with the hidden count', async () => {
  app = await electron.launch({
    executablePath: join(ROOT, 'node_modules', 'electron', 'dist', 'electron'),
    args: ['--no-sandbox', ROOT],
    env: {
      ...process.env,
      HOME: fh.home,
      CLAUDESPACE_USER_DATA: ud,
      TMUX: '',
      CSAGENT_HOSTNAME: 'vm',
    } as Record<string, string>,
  });
  const win = await app.firstWindow();
  const errors: string[] = [];
  win.on('pageerror', (e) => errors.push(e.message));
  win.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  await win.setViewportSize({ width: 1440, height: 900 });
  await expect(win.locator('[data-conn="online"]').first()).toBeVisible({ timeout: 30_000 });
  await expect(win.getByTestId('splash')).toHaveCount(0, { timeout: 15_000 });

  const row = win.getByTestId('tab-row');
  const tab = (name: string) => row.locator(`[data-tab="${name}"]`);
  const active = row.locator('[role="tab"][aria-selected="true"]');
  const list = win.getByTestId('tab-list');
  const add = row.getByRole('button', { name: 'Новый чат' });
  await expect(row.getByRole('tab')).toHaveCount(NAMES.length);

  // 1440 px: every tab is on screen, two chats of one project are told apart
  await expect.poll(() => inView(win)).toEqual(NAMES);
  await expect(tab('web-shop')).toContainText('Alpha· Починка сборки');
  await expect(tab('web-shop-2')).toContainText('Alpha· Моё название');
  await expect(tab('research')).toHaveText('Beta');
  await expect(list).not.toContainText(/\d/);
  // two chats in Alpha: the project shows the one that works, not the one with only a background command
  await expect(win.getByTestId('project-Alpha').getByRole('img')).toHaveAccessibleName('думает');
  await win.screenshot({ path: join(SHOTS, '47-tabs-many.png') });
  await win.evaluate(() => window.cs.invoke('settings.set', { appearance: { theme: 'light' } }));
  await expect.poll(() => win.evaluate(() => document.documentElement.dataset.theme)).toBe('light');
  await win.screenshot({ path: join(SHOTS, '48-tabs-many-light.png') });

  // the smallest window: some do not fit, the list button counts them and says one of them waits for an answer
  await win.setViewportSize({ width: 960, height: 600 });
  await expect.poll(async () => (await inView(win)).length).toBeLessThan(NAMES.length);
  const hidden = NAMES.length - (await inView(win)).length;
  await expect(list).toHaveText(String(hidden));
  await expect(list).toHaveAttribute('title', new RegExp(`Не поместились: ${hidden}\nИз них ждут ответа: 1`));
  await expect(add).toBeInViewport({ ratio: 1 });

  // the keyboard goes to the last tab: it scrolls into view, the buttons stay
  await win.keyboard.press('Control+Shift+Tab');
  await expect(active).toHaveAttribute('data-tab', 'research');
  await expect.poll(() => inView(win)).toContain('research');
  await expect(add).toBeInViewport({ ratio: 1 });
  await expect(list).toBeInViewport({ ratio: 1 });
  await win.screenshot({ path: join(ROOT, 'test-results', 'tabs-narrow-light.png') });

  // the wheel moves the row, and the active tab does not pull it back
  await row.getByRole('tablist').hover();
  await win.mouse.wheel(0, -3000);
  await expect.poll(() => inView(win)).toContain('web-shop');
  await win.waitForTimeout(300);
  expect(await inView(win)).not.toContain('research');

  // the list has every tab with its state; picking one that is off screen brings it into view
  await list.click();
  const items = win.locator('[role="menuitem"][data-ui="menu.new.focusTab"]');
  await expect(items).toHaveCount(NAMES.length);
  await expect(items.first()).toContainText('Alpha · Починка сборки');
  await expect(items.first()).toContainText('думает');
  await expect(items.nth(1)).toContainText('работает в фоне');
  await expect(items.last()).toContainText('ждёт ответа');
  const menu = (await win.getByRole('menu').boundingBox())!;
  expect(menu.y + menu.height).toBeLessThanOrEqual(600);
  await win.screenshot({ path: join(ROOT, 'test-results', 'tabs-list-light.png') });
  await items.filter({ hasText: 'billing' }).click();
  await expect(active).toHaveAttribute('data-tab', 'billing');
  await expect.poll(() => inView(win)).toContain('billing');

  // × of an inactive tab shows on hover and closes that tab only
  await tab('auth-service').hover();
  await tab('auth-service').getByRole('button', { name: 'Закрыть вкладку' }).click();
  await expect(tab('auth-service')).toHaveCount(0);
  await expect(active).toHaveAttribute('data-tab', 'billing');

  // dragging changes the order
  await tab('billing').dragTo(tab('design-system'));
  await expect
    .poll(() => row.getByRole('tab').evaluateAll((x) => x.map((e) => (e as HTMLElement).dataset.tab)))
    .toEqual([...NAMES.slice(0, 10), 'billing', 'design-system', 'research']);

  // a new tab opens at the end, in view
  await win.keyboard.press('Control+Shift+S');
  await expect(row.getByRole('tab')).toHaveCount(NAMES.length);
  await expect(active).toHaveAttribute('data-tab', /^shell /);
  await expect.poll(() => inView(win)).toContain(await active.getAttribute('data-tab'));

  // the middle button closes a tab, the right one opens its menu
  await active.click({ button: 'middle' });
  await expect(row.getByRole('tab')).toHaveCount(NAMES.length - 1);
  await active.click({ button: 'right' });
  await expect(win.getByRole('menuitem', { name: 'Отключить вкладку' })).toBeVisible();
  await win.keyboard.press('Escape');
  await expect(win.getByRole('menu')).toHaveCount(0);

  // the list works from the keyboard and gives the focus back
  await list.focus();
  await win.keyboard.press('Enter');
  await expect(items).toHaveCount(NAMES.length - 1);
  await win.keyboard.press('Escape');
  await expect(list).toBeFocused();

  // «+»: a new chat in the project of the active tab, in view
  await add.click();
  await expect(row.getByRole('tab')).toHaveCount(NAMES.length);
  await expect.poll(() => inView(win)).toContain(await active.getAttribute('data-tab'));
  expect(errors).toEqual([]);
});
