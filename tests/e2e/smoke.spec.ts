/// <reference lib="dom" />
// Electron e2e (Playwright _electron) in local mode against a fake HOME and a dedicated tmux socket.
// Needs an X display: DISPLAY (xvfb-run or an existing session). Screenshots go to docs/screenshots/.
import { _electron as electron, expect, test } from '@playwright/test';
import type { ElectronApplication, Page } from '@playwright/test';
import { execFileSync, spawn } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ROOT, TMUX_SOCKET, ensureBundle, killTmux, makeFakeHome, tmux } from '../integration/helpers';
import type { FakeHome } from '../integration/helpers';
import type {} from '../../src/preload/api';

const SHOTS = join(ROOT, 'docs', 'screenshots');
let fh: FakeHome;
let ud: string;
let limitsServer: Server | null = null;
let limitsUrl = '';
let limitsStatus = 200;

async function launch(
  extraEnv: Record<string, string> = {},
): Promise<{ app: ElectronApplication; win: Page; errors: string[] }> {
  const app = await electron.launch({
    executablePath: join(ROOT, 'node_modules', 'electron', 'dist', 'electron'),
    args: ['--no-sandbox', ROOT],
    // CSAGENT_HOSTNAME + the fake ~/.tmux.conf: the real host name must not end up in docs/screenshots
    env: {
      ...process.env,
      HOME: fh.home,
      CLAUDESPACE_USER_DATA: ud,
      TMUX: '',
      CSAGENT_HOSTNAME: 'vm',
      CLAUDESPACE_LIMITS_URL: limitsUrl,
      ...extraEnv,
    } as Record<string, string>,
  });
  const win = await app.firstWindow();
  const errors: string[] = [];
  win.on('pageerror', (e) => errors.push(e.message));
  win.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text());
  });
  await win.setViewportSize({ width: 1440, height: 900 }).catch(() => undefined);
  return { app, win, errors };
}

async function setTheme(win: Page, theme: 'dark' | 'light') {
  await win.evaluate((t) => window.cs.invoke('settings.set', { appearance: { theme: t } }), theme);
  await win.waitForTimeout(300);
}

test.beforeAll(async () => {
  test.skip(!process.env.DISPLAY, 'needs an X display');
  ensureBundle();
  killTmux();
  fh = makeFakeHome();
  writeFileSync(join(fh.home, '.tmux.conf'), `set -g status-right '"vm" %H:%M %d-%b-%y'\n`);
  // shell tabs: a neutral prompt, the real user and host name must not end up in docs/screenshots
  writeFileSync(join(fh.home, '.bashrc'), "PS1='vm:\\w$ '\n");
  writeFileSync(join(fh.home, '.bash_profile'), '. ~/.bashrc\n'); // shell tabs run bash -l
  writeFileSync(join(fh.home, '.sudo_as_admin_successful'), '');
  ud = mkdtempSync(join(tmpdir(), 'cs-e2e-ud-'));
  writeFileSync(
    join(ud, 'settings.json'),
    JSON.stringify({ connection: { mode: 'local', tmuxSocket: TMUX_SOCKET }, appearance: { theme: 'dark' } }),
  );
  mkdirSync(SHOTS, { recursive: true });
  // a fake ccusage with a week of numbers for the «Расход» charts (the real one reads ~/.claude logs)
  const day = (n: number) => new Date(Date.now() - n * 86400_000).toLocaleDateString('sv-SE');
  const tok = [12, 30, 0, 48, 22, 61, 35].map((m) => m * 1e6);
  const rows = tok.map((v, i) => ({
    date: day(6 - i),
    totalTokens: v,
    totalCost: v / 2.5e6,
    modelBreakdowns: [
      { modelName: 'claude-opus-5-5', inputTokens: v * 0.9, outputTokens: v * 0.1, cost: v / 2.5e6 },
    ],
  }));
  // two days belong to a folder the app does not know: «Другие»
  const unknown = (_: unknown, i: number) => i === 1 || i === 4;
  const claude = {
    projects: {
      [fh.alpha.replace(/[^A-Za-z0-9]/g, '-')]: rows.filter((r, i) => r.totalTokens && !unknown(r, i)),
      '-srv-old': rows.filter(unknown),
    },
  };
  const now = Date.now();
  const blocks = {
    blocks: [
      {
        startTime: new Date(now - 90 * 60_000).toISOString(),
        endTime: new Date(now + 210 * 60_000).toISOString(),
        totalTokens: 35e6,
        costUSD: 14,
        isActive: true,
        burnRate: { tokensPerMinute: 390_000, costPerHour: 9.3 },
        projection: { totalTokens: 117e6, totalCost: 46 },
        models: ['claude-opus-5-5'],
      },
    ],
  };
  mkdirSync(join(fh.home, 'fake-ccusage'), { recursive: true });
  for (const [k, v] of Object.entries({ claude, blocks }))
    writeFileSync(join(fh.home, 'fake-ccusage', `${k}.json`), JSON.stringify(v));
  writeFileSync(
    join(fh.home, '.local', 'bin', 'ccusage'),
    `#!/bin/sh\n[ "$1" = --version ] && echo 'ccusage 1' && exit\necho "$*" >> "$HOME/fake-ccusage/calls"\ncat "$HOME/fake-ccusage/$1.json"\n`,
    {
      mode: 0o755,
    },
  );
  // subscription limits (BACKLOG 24): a fake login and a local stand-in for api.anthropic.com/api/oauth/usage
  // (limits.py honours CLAUDESPACE_LIMITS_URL only for http://127.0.0.1). The 5-hour window resets 45 minutes
  // before ccusage's block ends, as it does for real (BACKLOG 17): the «До сброса» tile must take the real time.
  writeFileSync(
    join(fh.home, '.claude', '.credentials.json'),
    JSON.stringify({
      claudeAiOauth: {
        accessToken: 'sk-e2e-token',
        expiresAt: now + 8 * 3_600_000,
        subscriptionType: 'max',
        rateLimitTier: 'default_claude_max_5x',
      },
    }),
  );
  const iso = (ms: number) => new Date(ms).toISOString();
  const answer = {
    limits: [
      {
        kind: 'session',
        group: 'session',
        percent: 34,
        percent_precise: 34.2,
        severity: 'normal',
        resets_at: iso(now + 165 * 60_000),
        is_active: true,
      },
      {
        kind: 'weekly_all',
        group: 'weekly',
        percent: 81,
        severity: 'warning',
        resets_at: iso(now + 2 * 86_400_000 + 3 * 3_600_000),
        is_active: false,
      },
    ],
  };
  // a second account (the accounts test) signs in with its own token and has its own numbers
  const answerWork = {
    limits: [
      { ...answer.limits[0], percent: 3, percent_precise: 3.1 },
      { ...answer.limits[1], percent: 12, severity: 'normal' },
    ],
  };
  limitsServer = createServer((req, res) => {
    res.writeHead(limitsStatus, { 'Content-Type': 'application/json' });
    const work = /work@example\.com/.test(req.headers.authorization ?? '');
    res.end(limitsStatus === 200 ? JSON.stringify(work ? answerWork : answer) : '{}');
  });
  await new Promise<void>((r) => limitsServer?.listen(0, '127.0.0.1', r));
  limitsUrl = `http://127.0.0.1:${(limitsServer.address() as AddressInfo).port}/api/oauth/usage`;
});

test.afterAll(() => {
  limitsServer?.close();
  killTmux();
  fh?.cleanup();
  if (ud) rmSync(ud, { recursive: true, force: true });
});

test('main window, sidebar, terminal, overlays, reconnect, restore', async () => {
  const first = await launch();
  let { app, win } = first;
  // online: projects from the fake HOME, status bar with the agent data
  await expect(win.getByTestId('project-Alpha')).toBeVisible({ timeout: 30_000 });
  await expect(win.locator('[data-conn="online"]').first()).toBeVisible();
  await expect(win.getByTestId('start-screen')).toBeVisible();
  // the splash lingers ~0.65 s after going online ("Готово" + fade); the first screenshot must not catch it
  await expect(win.getByTestId('splash')).toHaveCount(0);
  const fontsOk = await win.evaluate(async () => {
    await document.fonts.load('13px Inter', 'Привет');
    await document.fonts.load('14px "JetBrains Mono"', 'Привет');
    return (
      document.fonts.check('13px Inter', 'Привет') && document.fonts.check('14px "JetBrains Mono"', 'Привет')
    );
  });
  expect(fontsOk).toBe(true);
  await win.screenshot({ path: join(SHOTS, '01-main-dark.png') });
  await setTheme(win, 'light');
  expect(await win.evaluate(() => document.documentElement.dataset.theme)).toBe('light');
  await win.screenshot({ path: join(SHOTS, '02-main-light.png') });
  await setTheme(win, 'dark');

  // chats tab + right panel for a chat
  await win.getByRole('tab', { name: 'Чаты' }).click();
  await win.getByTestId('chat-11111111-1111-4111-8111-111111111111').click();
  await expect(win.locator('[data-right-panel]')).toContainText('Готово, собрал.');
  await win.screenshot({ path: join(SHOTS, '03-chats-info.png') });

  // project -> Enter = new chat in a tmux tab; the fake claude prints into the terminal
  await win.getByRole('tab', { name: 'Проекты' }).click();
  await win.getByTestId('project-Alpha').dblclick();
  const term = win.locator('[data-terminal][data-term-state="live"]');
  await expect(term).toBeVisible({ timeout: 15_000 });
  await expect(win.locator('.xterm-rows').first()).toContainText('fake claude', { timeout: 10_000 });
  await expect(win.getByTestId('session-Alpha')).toBeVisible({ timeout: 10_000 });
  // type Cyrillic + box drawing through the terminal
  await win.locator('.xterm-helper-textarea').first().focus();
  await win.keyboard.type('echo привет ─│┌ ✻');
  await expect(win.locator('.xterm-rows').first()).toContainText('привет ─│┌ ✻', { timeout: 5000 });
  await win.screenshot({ path: join(SHOTS, '04-terminal.png') });
  // BACKLOG 6: the WebGL glyph check ran (Linux default is WebGL) and, with correct glyphs here, kept WebGL
  await expect
    .poll(() => readFileSync(join(ud, 'logs', 'main.log'), 'utf8').match(/\[webgl-probe\] (.*)/)?.[1] ?? '', {
      timeout: 10_000,
    })
    .toMatch(/"ok":true/);
  // the canvas font setter accepts a value with a leading space (xterm's WebGL atlas font starts with one)
  expect(
    await win.evaluate(() => {
      const ctx = document.createElement('canvas').getContext('2d')!;
      ctx.font = ' normal 15px serif';
      return ctx.font;
    }),
  ).toBe('15px serif');
  // narrow window (minimum size): the right panel hides itself, the tab strip and the status bar must still fit
  await win.setViewportSize({ width: 960, height: 600 });
  await win.waitForTimeout(300);
  await win.screenshot({ path: join(SHOTS, '12-narrow.png') });
  await win.setViewportSize({ width: 1440, height: 900 });

  // right panel for the session: Claude registered for its pane -> chat title, status, last prompt (no screen copy)
  const [paneId, panePid] = tmux('list-panes', '-t', '=Alpha', '-F', '#{pane_id} #{pane_pid}')
    .trim()
    .split(' ');
  const procStart = readFileSync(`/proc/${panePid}/stat`, 'utf8').split(')').pop()?.trim().split(' ')[19];
  writeFileSync(
    join(fh.home, '.claude', 'sessions', `${panePid}.json`),
    JSON.stringify({
      pid: Number(panePid),
      sessionId: '11111111-1111-4111-8111-111111111111',
      cwd: fh.alpha,
      procStart,
      status: 'busy',
      statusUpdatedAt: Date.now() - 125_000,
      tmux: `Alpha:@1.${paneId}`,
    }),
  );
  await win.getByTestId('session-Alpha').click();
  const info = win.locator('[data-session-info]');
  await expect(info).toContainText('Починка сборки', { timeout: 10_000 });
  await expect(info).toContainText('думает 2 мин');
  await expect(info.locator('[data-last-prompt]')).toHaveText('почини сборку');
  await expect(info).toContainText('только это окно');
  await win.screenshot({ path: join(SHOTS, '09-session-info.png') });
  await setTheme(win, 'light');
  await win.screenshot({ path: join(SHOTS, '13-session-light.png') });
  await setTheme(win, 'dark');
  // Claude bar under the terminal: busy -> only «Прервать»; idle -> /compact typed into its pane
  const bar = win.getByTestId('claude-bar');
  await expect(bar).toContainText('думает');
  await expect(bar.getByRole('button', { name: 'Сжать контекст' })).toBeDisabled();
  await expect(bar.getByRole('button', { name: 'Прервать' })).toBeVisible();
  // the busy icon really turns (lib/spinner.ts, no CSS animation)
  const angle = () =>
    bar.locator('.anim-spin').evaluate((el) => [getComputedStyle(el).transform, el.getAnimations().length]);
  const [was, animations] = await angle();
  expect(animations).toBe(0);
  await expect.poll(async () => (await angle())[0]).not.toBe(was);
  const reg = join(fh.home, '.claude', 'sessions', `${panePid}.json`);
  writeFileSync(reg, readFileSync(reg, 'utf8').replace('"status":"busy"', '"status":"idle"'));
  await expect(bar).toContainText('простаивает', { timeout: 5000 });
  await expect(bar.getByRole('button', { name: 'Прервать' })).toHaveCount(0);
  // the turn is over, a background command still runs: a status of its own, the prompt is free
  writeFileSync(reg, readFileSync(reg, 'utf8').replace('"status":"idle"', '"status":"shell"'));
  await expect(bar).toContainText('работает в фоне', { timeout: 5000 });
  await expect(win.getByTestId('session-Alpha')).toContainText('работает в фоне');
  await expect(bar.getByRole('button', { name: 'Прервать' })).toHaveCount(0);
  await bar.getByRole('button', { name: 'Сжать контекст' }).click();
  await expect(win.locator('.xterm-rows').first()).toContainText('/compact', { timeout: 5000 });
  await bar.getByRole('button', { name: 'Очистить' }).click();
  await expect(win.getByRole('dialog')).toContainText('Начать разговор заново?');
  await win.screenshot({ path: join(SHOTS, '18-claude-bar.png') });
  await win.keyboard.press('Escape');
  writeFileSync(reg, readFileSync(reg, 'utf8').replace('"status":"shell"', '"status":"idle"'));
  await expect(bar).toContainText('простаивает', { timeout: 5000 });
  // «Прикрепить»: the system file dialog -> any file type lands in the VM cache, its path is typed into the chat
  const pc = mkdtempSync(join(tmpdir(), 'cs-pc-'));
  writeFileSync(join(pc, 'notes.md'), '# notes');
  writeFileSync(join(pc, 'spec v2.pdf'), '%PDF-1.7\n%fake\n');
  const chooser = win.waitForEvent('filechooser');
  await bar.getByRole('button', { name: 'Прикрепить' }).click();
  await (await chooser).setFiles([join(pc, 'notes.md'), join(pc, 'spec v2.pdf')]);
  await expect(win.locator('.xterm-rows').first()).toContainText('spec_v2.pdf', { timeout: 10_000 });
  await expect(win.locator('.xterm-rows').first()).toContainText('notes.md');
  const cached = join(fh.home, '.cache', 'claudespace', 'files');
  expect(
    readdirSync(cached)
      .flatMap((d) => readdirSync(join(cached, d)))
      .sort(),
  ).toEqual(['notes.md', 'spec_v2.pdf']);
  rmSync(pc, { recursive: true, force: true });
  writeFileSync(reg, readFileSync(reg, 'utf8').replace('"status":"idle"', '"status":"busy"'));
  await expect(bar).toContainText('думает', { timeout: 5000 });
  // chat title -> the chat in the «Чаты» list, selected
  await info.getByTitle('Показать в списке чатов').click();
  await expect(win.getByRole('tab', { name: 'Чаты' })).toHaveAttribute('aria-selected', 'true');
  await expect(win.getByTestId('chat-11111111-1111-4111-8111-111111111111')).toBeVisible();

  // Files and Git tabs (stage 5) for the Alpha project: tree, viewer, git groups, diff; secrets never listed
  await win.getByRole('tab', { name: 'Проекты' }).click();
  await win.getByTestId('project-Alpha').click();
  const panel = win.locator('[data-right-panel]');
  await panel.getByRole('tab', { name: 'Файлы' }).click();
  const tree = win.getByTestId('files-tree');
  await expect(tree.getByRole('button', { name: /^CLAUDE\.md/ })).toBeVisible({ timeout: 10_000 });
  await tree.getByRole('button', { name: /^CLAUDE\.md/ }).click();
  const viewer = win.getByRole('dialog');
  await expect(viewer.getByRole('heading', { name: 'Alpha' })).toBeVisible();
  await win.screenshot({ path: join(SHOTS, '14-file-viewer.png') });
  await viewer.getByRole('button', { name: 'Текст' }).click();
  await expect(viewer.locator('pre')).toContainText('# Alpha');
  await win.keyboard.press('Escape');
  await expect(viewer).toBeHidden();
  await panel.getByRole('tab', { name: 'Git' }).click();
  await expect(panel).toContainText('Новые файлы', { timeout: 10_000 });
  await expect(panel).toContainText('main');
  await panel.getByRole('button', { name: /CLAUDE\.md/ }).click();
  await expect(viewer.locator('pre')).toContainText('+# Alpha');
  await win.screenshot({ path: join(SHOTS, '15-git-diff.png') });
  await win.keyboard.press('Escape');
  await setTheme(win, 'light');
  await win.screenshot({ path: join(SHOTS, '17-git-light.png') });
  await setTheme(win, 'dark');
  // a task in its own worktree (needs a first commit): created from the Git tab, listed, removed
  const gitEnv = {
    ...process.env,
    GIT_AUTHOR_NAME: 'T',
    GIT_AUTHOR_EMAIL: 't@example.com',
    GIT_COMMITTER_NAME: 'T',
    GIT_COMMITTER_EMAIL: 't@example.com',
  };
  writeFileSync(join(fh.alpha, 'tool.py'), 'def run():\n    return "ok"  # done\n');
  execFileSync('git', ['-C', fh.alpha, 'add', '-A'], { env: gitEnv });
  execFileSync('git', ['-C', fh.alpha, 'commit', '-qm', 'first'], { env: gitEnv });
  await panel.getByRole('button', { name: 'Новая задача' }).click();
  const taskDlg = win.getByRole('dialog');
  await taskDlg.getByLabel('Что нужно сделать').fill('Fix login');
  await expect(taskDlg).toContainText('.claude/worktrees/fix-login');
  await taskDlg.getByLabel('Сразу открыть там новый чат').uncheck();
  await win.screenshot({ path: join(SHOTS, '21-new-task.png') });
  await taskDlg.getByRole('button', { name: 'Создать' }).click();
  const tasks = panel.getByTestId('git-tasks');
  await expect(tasks).toContainText('fix-login', { timeout: 10_000 });
  await expect(tasks).toContainText('без правок');
  expect(execFileSync('git', ['-C', fh.alpha, 'status', '--porcelain']).toString()).toBe('');
  await win.screenshot({ path: join(SHOTS, '22-git-tasks.png') });
  await tasks.getByRole('button', { name: 'Удалить задачу fix-login' }).click();
  await win.getByRole('dialog').getByRole('button', { name: 'Удалить' }).click();
  await expect(tasks).toBeHidden({ timeout: 10_000 });
  // a commit opens with its message, file list and patch
  await panel.getByRole('button', { name: 'Открыть коммит «first»' }).click();
  await expect(viewer.locator('pre')).toContainText('tool.py | 2 ++');
  await expect(viewer.locator('pre')).toContainText('+    return "ok"  # done');
  await win.keyboard.press('Escape');
  // upload from the PC: through main -> agent check -> SFTP; an existing name needs overwrite; ~/.ssh is refused
  const up = (dir: string, name: string, overwrite?: boolean) =>
    win.evaluate(
      ([dir, name, overwrite]) =>
        window.cs.invoke('file.upload', {
          dir: dir as string,
          name: name as string,
          data: new TextEncoder().encode('from the PC\n'),
          overwrite: overwrite as boolean,
        }),
      [dir, name, overwrite ?? false] as const,
    );
  expect(await up(fh.alpha, 'notes.txt')).toEqual({ ok: true, path: join(fh.alpha, 'notes.txt') });
  expect(readFileSync(join(fh.alpha, 'notes.txt'), 'utf8')).toBe('from the PC\n');
  expect(await up(fh.alpha, 'notes.txt')).toEqual({ ok: false, exists: true });
  expect((await up(fh.alpha, 'notes.txt', true)).ok).toBe(true);
  expect((await up(join(fh.home, '.ssh'), 'authorized_keys')).ok).toBe(false);
  await panel.getByRole('tab', { name: 'Файлы' }).click();
  await panel.getByRole('button', { name: 'Обновить' }).click();
  await expect(tree.getByRole('button', { name: /^notes\.txt/ })).toBeVisible();
  await win.screenshot({ path: join(SHOTS, '16-files.png') });
  // code is highlighted by its extension
  await tree.getByRole('button', { name: /^tool\.py/ }).click();
  await expect(viewer.locator('pre.hl .hljs-keyword').first()).toHaveText('def');
  await expect(viewer.locator('pre.hl .hljs-comment')).toHaveText('# done');
  await win.screenshot({ path: join(SHOTS, '26-highlight.png') });
  await win.keyboard.press('Escape');
  await panel.getByRole('tab', { name: 'Сведения' }).click();

  // palette
  await win.keyboard.press('Control+Shift+P');
  await expect(win.getByPlaceholder(/Чаты, проекты/)).toBeVisible();
  await win.keyboard.type('alp');
  await win.waitForTimeout(200);
  await win.screenshot({ path: join(SHOTS, '05-palette.png') });
  await win.keyboard.press('Escape');

  // «Настройки Claude»: the project's CLAUDE.md edited and saved on the VM; MCP keys never reach the window
  writeFileSync(
    join(fh.home, '.claude.json'),
    JSON.stringify({
      mcpServers: {
        pw: {
          command: '/usr/bin/npx',
          args: ['@playwright/mcp', '--key', 'sk-e2e-secret'],
          env: { K: 'sk-e2e-secret' },
        },
      },
    }),
  );
  // memory of two projects, a user skill, a plugin with a skill and a hook, a user hook: grouped by whose they are
  const claudeDir = join(fh.home, '.claude');
  const put = (dir: string, name: string, body: string) => {
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, name), body);
  };
  for (const [proj, slug] of [
    [fh.alpha, 'alpha-build'],
    [fh.beta, 'beta-deploy'],
  ] as const) {
    const mem = join(claudeDir, 'projects', proj.replace(/[^A-Za-z0-9]/g, '-'), 'memory');
    put(mem, 'MEMORY.md', `- [${slug}](${slug}.md)\n`);
    put(mem, `${slug}.md`, `---\nname: ${slug}\ndescription: Заметка проекта\n---\n\nТекст.\n`);
  }
  put(
    join(claudeDir, 'skills', 'review'),
    'SKILL.md',
    [
      '---\nname: review\ndescription: Проверка правок\n---\n',
      '## Признаки\n',
      '| Приём | Когда уместен |\n|---|:-:|\n| **Свечение** | только у фокуса |\n| ~~Градиент~~ | для иерархии |\n',
      '- [x] таблицы\n- [ ] всё остальное\n',
    ].join('\n'),
  );
  const plug = join(claudeDir, 'plugins', 'cache', 'demo-market', 'demo', '1.0.0');
  put(
    join(plug, 'skills', 'demo-skill'),
    'SKILL.md',
    '---\nname: demo-skill\ndescription: Скилл плагина\n---\n',
  );
  put(
    join(plug, 'hooks'),
    'hooks.json',
    JSON.stringify({
      hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'check.sh' }] }] },
    }),
  );
  put(
    join(claudeDir, 'plugins'),
    'installed_plugins.json',
    JSON.stringify({
      version: 2,
      plugins: { 'demo@demo-market': [{ scope: 'user', installPath: plug, version: '1.0.0' }] },
    }),
  );
  put(
    claudeDir,
    'settings.json',
    JSON.stringify({
      enabledPlugins: { 'demo@demo-market': true },
      hooks: { Stop: [{ hooks: [{ type: 'command', command: '~/.claude/hooks/notify.sh' }] }] },
    }),
  );
  await win.getByRole('button', { name: /^Настройки Claude/ }).click();
  const cs = win.locator('[data-claude-screen]');
  const alphaDocs = cs.locator('[data-group^="instructions:"][data-group$="/projects/Alpha"]');
  await expect(alphaDocs.getByRole('button', { name: /^Alpha.*текущий проект/ })).toBeVisible({
    timeout: 10_000,
  });
  await expect(cs.locator('[data-group="instructions:user"]')).toContainText('Для всех проектов');
  await alphaDocs.getByRole('button', { name: /^CLAUDE\.md/ }).click();
  const editor = cs.getByRole('textbox');
  await expect(editor).toHaveValue(/# Alpha/);
  await editor.press('End');
  await editor.pressSequentially('\nПиши тесты.');
  await expect(cs).toContainText('есть несохранённые правки');
  await editor.press('Control+s');
  await expect(cs).toContainText('сохранено', { timeout: 5000 });
  expect(readFileSync(join(fh.alpha, 'CLAUDE.md'), 'utf8')).toContain('Пиши тесты.');
  await win.screenshot({ path: join(SHOTS, '19-claude-instructions.png') });
  // memory: the current project's group is open, other projects' groups are closed until clicked
  await cs.getByRole('button', { name: /^Память/ }).click();
  const alphaMem = cs.locator('[data-group*="-projects-Alpha/memory"]');
  const betaMem = cs.locator('[data-group*="-projects-Beta/memory"]');
  await expect(alphaMem.getByRole('button', { name: /^alpha-build/ })).toBeVisible();
  const betaHead = betaMem.getByRole('button', { name: /^Beta/ });
  await expect(betaHead).toHaveAttribute('aria-expanded', 'false');
  await expect(betaMem.getByRole('button', { name: /^beta-deploy/ })).toBeHidden();
  await betaHead.click();
  await expect(betaHead).toHaveAttribute('aria-expanded', 'true');
  await betaMem.getByRole('button', { name: /^beta-deploy/ }).click();
  await expect(editor).toHaveValue(/name: beta-deploy/);
  await win.screenshot({ path: join(SHOTS, '30-claude-memory.png') });
  await setTheme(win, 'light');
  await win.screenshot({ path: join(SHOTS, '31-claude-memory-light.png') });
  await setTheme(win, 'dark');
  // the open/closed state survives switching sections
  await cs.getByRole('button', { name: /^Скиллы/ }).click();
  await expect(cs.locator('[data-group="skills:user:"]')).toContainText('review');
  // GFM in a skill file: a real table (not pipes as text), strikethrough, a task list
  const doc = cs.locator('.md-doc');
  await expect(doc.locator('.md-table th').first()).toHaveText('Приём');
  await expect(doc.locator('td').first()).toHaveText('Свечение');
  await expect(doc.locator('td del')).toHaveText('Градиент');
  await expect(doc.locator('input[type=checkbox]')).toHaveCount(2);
  await expect(doc).not.toContainText('|---|');
  // front matter is a yaml block, not a rule plus a heading
  await expect(doc.locator('hr')).toHaveCount(0);
  await expect(doc.locator('pre code').first()).toContainText('description: Проверка правок');
  await win.screenshot({ path: join(SHOTS, '33-markdown-table.png') });
  await setTheme(win, 'light');
  await win.screenshot({ path: join(ROOT, 'test-results', 'markdown-table-light.png') });
  await setTheme(win, 'dark');
  const demoSkills = cs.locator('[data-group="skills:plugin:demo"]');
  await expect(demoSkills).toContainText('Плагин demo');
  // collapsed here; opening the skill from its plugin below must open the group again
  await demoSkills.getByRole('button', { name: /^Плагин demo/ }).click();
  await expect(demoSkills.getByRole('button', { name: /^Плагин demo/ })).toHaveAttribute(
    'aria-expanded',
    'false',
  );
  await cs.getByRole('button', { name: /^Память/ }).click();
  await expect(betaHead).toHaveAttribute('aria-expanded', 'true');
  // a plugin lists what it brings: its skills and hooks
  await cs.getByRole('button', { name: /^Плагины/ }).click();
  const demo = cs.locator('[data-group="plugins:demo@demo-market"]');
  await expect(demo).toContainText('demo-skill');
  await expect(demo).toContainText('PreToolUse');
  await win.screenshot({ path: join(SHOTS, '32-claude-plugins.png') });
  // a skill under its plugin opens in the Skills section, selected, with its group open
  await demo.getByRole('button', { name: /^demo-skill/ }).click();
  await expect(cs).toHaveAttribute('data-claude-screen', 'skills');
  await expect(demoSkills.getByRole('button', { name: /^Плагин demo/ })).toHaveAttribute(
    'aria-expanded',
    'true',
  );
  await expect(demoSkills.getByRole('button', { name: /^demo-skill/ })).toHaveAttribute(
    'aria-current',
    'true',
  );
  await expect(cs.locator('.md-doc pre code').first()).toContainText('name: demo-skill');
  await cs.getByRole('button', { name: /^Хуки/ }).click();
  await expect(cs.locator('[data-group="hooks:user:"]')).toContainText('notify.sh');
  await expect(cs.locator('[data-group="hooks:plugin:demo"]')).toContainText('check.sh');
  await cs.getByRole('button', { name: /MCP-серверы/ }).click();
  await expect(cs.locator('[data-group="mcp:user"]')).toContainText('npx @playwright/mcp');
  await expect(cs).not.toContainText('sk-e2e-secret');
  await win.screenshot({ path: join(SHOTS, '20-claude-mcp.png') });
  await win.keyboard.press('Escape');

  // «Расход»: subscription limits (fake endpoint), the current window and the week by day, project and model
  // (fake ccusage)
  const usageBtn = win.getByTestId('status-usage');
  await expect(usageBtn).toHaveAccessibleName('5 ч: 34% · неделя: 81%');
  await expect(usageBtn.locator('[data-limit="5 ч"]')).toHaveText('5 ч34%');
  await expect(usageBtn.locator('[data-limit="неделя"]')).toHaveText('неделя81%');
  // the status bar has real limits, so nothing ran ccusage until its own screen opens
  expect(existsSync(join(fh.home, 'fake-ccusage', 'calls'))).toBe(false);
  await usageBtn.click();
  const lim = win.getByTestId('usage-limits');
  await expect(lim).toContainText('Max 5x');
  await expect(lim).toContainText('Окно 5 часов');
  // near midnight the reset falls on the next day: «сброс завтра в 00:56»
  await expect(lim).toContainText(/сброс (завтра )?в \d\d:\d\d, через 2 ч \d+ мин/);
  await expect(lim).toContainText('Неделя, все модели');
  await expect(lim.getByRole('progressbar')).toHaveCount(2);
  await expect(lim.getByLabel('близко к лимиту')).toBeVisible();
  const usage = win.getByTestId('usage-report');
  await expect(usage).toBeVisible({ timeout: 30_000 });
  await expect(win.getByTestId('usage-window')).toContainText('35.0M');
  // the exact reset (2 h 4x min), not the end of ccusage's block (3 h 29 min)
  await expect(win.getByTestId('usage-window')).toContainText(/2 ч \d\d мин/);
  await expect(win.getByTestId('usage-window')).not.toContainText('примерно');
  await expect(usage).toContainText('всего 208.0M');
  await expect(usage).toContainText('Alpha');
  await expect(usage).toContainText('opus 5.5');
  await usage.locator('svg rect').nth(5).hover();
  await expect(usage.getByRole('status')).toContainText('61.0M');
  await win.screenshot({ path: join(SHOTS, '23-usage.png') });
  await setTheme(win, 'light');
  await win.screenshot({ path: join(SHOTS, '24-usage-light.png') });
  await setTheme(win, 'dark');
  // a refresh reads only yesterday and today, the closed days are kept
  const daily = () =>
    readFileSync(join(fh.home, 'fake-ccusage', 'calls'), 'utf8')
      .split('\n')
      .filter((l) => l.startsWith('claude daily'));
  const sinceDay = (n: number) =>
    new Date(Date.now() - n * 86400_000).toLocaleDateString('sv-SE').replaceAll('-', '');
  expect(daily()).toHaveLength(1);
  expect(daily()[0]).toContain(`--since ${sinceDay(6)}`);
  await usage.getByRole('button', { name: 'Обновить' }).click();
  await expect.poll(daily).toHaveLength(2);
  expect(daily()[1]).toContain(`--since ${sinceDay(1)}`);
  await expect(usage).toContainText('всего 208.0M');
  // ccusage stops working: the reason is shown, the last numbers stay, also when the screen is opened again
  const bin = join(fh.home, '.local', 'bin', 'ccusage');
  const works = readFileSync(bin, 'utf8');
  writeFileSync(bin, "#!/bin/sh\necho 'no space left' >&2\nexit 1\n");
  await usage.getByRole('button', { name: 'Обновить' }).click();
  await expect(usage.getByRole('status').first()).toContainText(
    'Не удалось загрузить: ccusage: no space left.',
  );
  await expect(usage).toContainText('всего 208.0M');
  await win.screenshot({ path: join(ROOT, 'test-results', 'usage-failed.png') });
  writeFileSync(bin, works);
  await usage.getByRole('button', { name: 'Обновить' }).click();
  await expect(usage.getByRole('status')).toHaveCount(0);
  // the token stops working: the reason is shown, the last limits stay with their time
  limitsStatus = 401;
  await lim.getByRole('button', { name: 'Обновить' }).click();
  await expect(lim.getByRole('status')).toContainText('Токен входа Claude Code истёк');
  await expect(lim.getByRole('status')).toContainText(/Показаны данные на \d\d:\d\d\./);
  await expect(lim).toContainText('34%');
  await win.screenshot({ path: join(ROOT, 'test-results', 'usage-limits-expired.png') });
  limitsStatus = 200;
  await lim.getByRole('button', { name: 'Обновить' }).click();
  await expect(lim.getByRole('status')).toHaveCount(0);
  await win.keyboard.press('Escape');

  // split view: two side by side; an empty pane takes the next tab opened; back to one
  await win.getByTestId('split-menu').click();
  await win.getByRole('menuitem', { name: 'Две рядом' }).click();
  const empty = win.locator('[data-empty-pane="1"]');
  await expect(empty).toBeVisible();
  await expect(win.locator('[data-pane="0"]')).toBeVisible();
  await empty.click();
  await win.keyboard.press('Control+Shift+S');
  await expect(win.locator('[data-pane="1"]')).toBeVisible({ timeout: 10_000 });
  await expect(empty).toBeHidden();
  // each pane says which chat it shows; the tmux status line of the Claude pane is cut off (one row clipped)
  await expect(win.locator('[data-pane="0"]')).toContainText('· Починка сборки');
  expect(
    await win.locator('[data-pane="0"] .xterm-screen').evaluate((el) => (el as HTMLElement).style.clipPath),
  ).toMatch(/^inset\(0px 0px [1-9]\d*px/);
  expect(
    await win.locator('[data-pane="1"] .xterm-screen').evaluate((el) => (el as HTMLElement).style.clipPath),
  ).toBe(''); // a shell tab has no tmux
  await win.screenshot({ path: join(SHOTS, '25-split.png') });
  await win.locator('[data-pane="0"]').click({ position: { x: 200, y: 200 } });
  await expect(win.getByTestId('claude-bar')).toBeVisible(); // focus is back on the Claude tab
  await win.keyboard.press('Control+Alt+ArrowRight');
  await expect(win.getByTestId('claude-bar')).toBeHidden(); // the shell pane has no Claude bar
  await win.keyboard.press('Control+Shift+W');
  await win.getByTestId('split-menu').click();
  await win.getByRole('menuitem', { name: 'Одна вкладка' }).click();
  await expect(win.locator('[data-pane="1"]')).toHaveCount(0);

  // system overlay (doctor) and settings
  await win.evaluate(() => document.querySelector<HTMLElement>('[data-testid="status-conn"]')?.blur());
  await win.getByRole('button', { name: /Claude claude-1.0.0/ }).click();
  await expect(win.getByText('Реестр запущенных Claude')).toBeVisible({ timeout: 30_000 });
  await win.screenshot({ path: join(SHOTS, '06-system-doctor.png') });
  await win.keyboard.press('Escape');
  await win.getByRole('button', { name: /^Настройки \(/ }).click();
  await win.getByRole('button', { name: 'Внешний вид' }).click();
  await win.screenshot({ path: join(SHOTS, '07-settings.png') });
  // hints are hidden until the pointer rests on a setting's name, then shown as a tooltip
  const settingsBox = win.locator('[data-settings]');
  await win.getByRole('button', { name: 'Терминал' }).click();
  await expect(win.getByRole('tooltip')).toHaveCount(0);
  await settingsBox.getByText('Отрисовка', { exact: true }).hover();
  await expect(win.getByRole('tooltip')).toContainText('WebGL рисует на видеокарте', { timeout: 3000 });
  await win.screenshot({ path: join(SHOTS, '27-settings-hint.png') });
  await win.mouse.move(5, 5);
  await win.getByRole('button', { name: 'Уведомления' }).click();
  await expect(settingsBox.getByRole('button', { name: 'Обзор…' })).toBeVisible();
  await win.screenshot({ path: join(SHOTS, '28-settings-notify.png') });
  await win.getByRole('button', { name: 'ПК ↔ VM' }).click();
  await win.screenshot({ path: join(SHOTS, '29-settings-pclink.png') });
  await win.keyboard.press('Escape');

  // sudo prompt from the VM (BACKLOG 11): the installed askpass.py, run like sudo does -> modal -> its stdout
  const sudoPw = 'e2e-пароль 42';
  const sudo = spawn(
    'sh',
    ['-c', '"$0" "$1"', join(fh.home, '.local/lib/claudespace/askpass.py'), '[sudo] password for u:'],
    { env: { PATH: process.env.PATH, HOME: fh.home, LANG: 'C.UTF-8' }, stdio: ['ignore', 'pipe', 'pipe'] },
  );
  let sudoOut = '';
  sudo.stdout.on('data', (b: Buffer) => (sudoOut += b.toString('utf8')));
  const sudoDone = new Promise<number | null>((r) => sudo.on('close', r));
  await expect(win.getByTestId('askpass-input')).toBeVisible({ timeout: 15_000 });
  await expect(win.getByTestId('askpass-command')).toContainText('sh -c');
  await win.getByTestId('askpass-input').fill(sudoPw);
  await win.screenshot({ path: join(SHOTS, '10-askpass.png') });
  await win.keyboard.press('Enter');
  expect(await sudoDone).toBe(0);
  expect(sudoOut).toBe(sudoPw + '\n');
  await expect(win.getByTestId('askpass-input')).toBeHidden();
  expect(readFileSync(join(ud, 'logs', 'main.log'), 'utf8')).not.toContain(sudoPw);

  // full-text search through transcripts (stage 6): Ctrl+Shift+H, streamed hits, click shows the chat in the list
  await win.keyboard.press('Control+Shift+H');
  await win.getByTestId('chat-search-input').fill('почини');
  const hit = win.getByTestId('search-hit-11111111-1111-4111-8111-111111111111');
  await expect(hit).toBeVisible({ timeout: 15_000 });
  await expect(hit.locator('mark')).toHaveText('почини');
  await expect(win.getByTestId('chat-search-status')).toContainText('найдено чатов: 1');
  await win.screenshot({ path: join(SHOTS, '11-chat-search.png') });
  await hit.click();
  await expect(win.getByTestId('chat-search-input')).toBeHidden();
  await expect(win.getByRole('tab', { name: 'Чаты' })).toHaveAttribute('aria-selected', 'true');

  // close to tray: the window only hides, the app (and the connection) stay; showing it again works
  await win.evaluate(() => window.cs.invoke('settings.set', { tray: { closeToTray: true } }));
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.close());
  await expect
    .poll(() => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.isVisible()))
    .toBe(false);
  expect(await win.evaluate(() => window.cs.invoke('conn.state').then((s) => s.kind))).toBe('online');
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.show());
  await win.evaluate(() => window.cs.invoke('settings.set', { tray: { closeToTray: false } }));

  // Ctrl+B d inside the terminal: the tab is detached, not closed
  await win.locator('.xterm-helper-textarea').first().focus();
  await win.keyboard.press('Control+b');
  await win.keyboard.press('d');
  await expect(win.locator('[data-term-state="detached"]')).toBeVisible({ timeout: 10_000 });
  await win.getByRole('button', { name: 'Подключить снова' }).click();
  await expect(win.locator('[data-term-state="live"]')).toBeVisible({ timeout: 10_000 });

  // debug drop: offline overlay over the text that was there, then automatic reconnect + reattach
  const rows = win.locator('.xterm-rows').first();
  await expect(rows).toContainText('notes.md', { timeout: 10_000 }); // `live` comes before tmux redraws
  await win.evaluate(() => window.cs.invoke('conn.debugDrop'));
  await expect(win.getByText('Нет связи с VM').first()).toBeVisible({ timeout: 10_000 });
  await expect(rows).toContainText('notes.md');
  await win.waitForTimeout(250); // let the state card finish its entry motion (DESIGN §5.6)
  await win.screenshot({ path: join(SHOTS, '08-offline.png') });
  await expect(win.locator('[data-term-state="live"]')).toBeVisible({ timeout: 30_000 });

  // session killed from outside -> "Сессия завершена"
  const name = (await win.locator('[role="tab"][data-tab]').first().getAttribute('data-tab')) as string;
  await win.waitForTimeout(800);
  await app.close();

  // restart: the tmux tab is restored and reattached
  const second = await launch();
  ({ app, win } = second);
  const errors = second.errors;
  await expect(win.locator(`[role="tab"][data-tab="${name}"]`)).toBeVisible({ timeout: 30_000 });
  await expect(win.locator('[data-term-state="live"]')).toBeVisible({ timeout: 30_000 });
  tmux('kill-session', '-t', `=${name}`);
  await expect(win.getByText(`Сессия «${name}» завершена`)).toBeVisible({ timeout: 15_000 });
  await win.waitForTimeout(250); // entry motion of the state card
  await win.screenshot({ path: join(SHOTS, '09-session-ended.png') });
  expect(first.errors.filter((e) => !/Autofill|DevTools/.test(e))).toEqual([]);
  expect(errors.filter((e) => !/Autofill|DevTools/.test(e))).toEqual([]);
  await app.close();
});

// Claude Code accounts (BACKLOG 23): add one, sign in through the app's window, switch the current one, start a
// chat on it, remove it. The fake claude prints the sign-in link from ~/.fake-login-url, a local page stands in for
// claude.ai; main and the agent accept http://127.0.0.1 only with CLAUDESPACE_LOGIN_TEST=1.
test('accounts: add, sign in through the window, switch, new chat, remove', async () => {
  const signIn = createServer((req, res) => {
    const path = (req.url ?? '').split('?')[0];
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    if (path === '/oauth/authorize')
      res.end(
        '<!doctype html><title>Sign in</title><h1>Sign in (test)</h1>' +
          '<a id="authorize" href="/oauth/code/callback?code=good-code&state=good-state">Authorize</a>',
      );
    else res.end('<!doctype html><title>Code</title><p>good-code#good-state</p>');
  });
  await new Promise<void>((r) => signIn.listen(0, '127.0.0.1', r));
  const port = (signIn.address() as AddressInfo).port;
  writeFileSync(join(fh.home, '.fake-login-url'), `http://127.0.0.1:${port}/oauth/authorize?z-test`);
  writeFileSync(join(fh.home, '.claude', '.fake-login'), 'main@example.com');
  killTmux();
  const { app, win, errors } = await launch({ CLAUDESPACE_LOGIN_TEST: '1' });
  try {
    await expect(win.getByTestId('status-usage')).toBeVisible({ timeout: 30_000 });
    // one account: no switcher in the status bar
    await expect(win.getByTestId('status-account')).toHaveCount(0);
    await win.getByTestId('status-usage').click();
    await win.getByRole('button', { name: 'Аккаунты', exact: true }).click();
    const pane = win.getByTestId('accounts');
    const main = pane.getByTestId('account-main');
    await expect(main).toContainText('Основной');
    await expect(main).toContainText('текущий');
    await expect(main).toContainText('main@example.com · Max 5x');

    // add: a bad address is caught before anything runs
    await pane.getByRole('button', { name: 'Добавить аккаунт' }).click();
    await win.getByLabel('Название').fill('Рабочий');
    await win.getByLabel(/Почта аккаунта/).fill('work@example');
    await expect(win.getByText('Проверьте адрес почты.')).toBeVisible();
    await expect(win.getByRole('button', { name: 'Добавить и войти' })).toBeDisabled();
    await win.getByLabel(/Почта аккаунта/).fill('work@example.com');
    const opened = app.waitForEvent('window');
    await win.getByRole('button', { name: 'Добавить и войти' }).click();
    const login = win.getByTestId('account-login');
    const loginDlg = win.getByRole('dialog', { name: 'Вход в аккаунт «Рабочий»' });
    await expect(login).toHaveAttribute('data-step', 'waiting', { timeout: 20_000 });
    await expect(login).toContainText('Войдите как work@example.com');
    const signWin = await opened;
    await expect(signWin.locator('#authorize')).toBeVisible();
    await win.screenshot({ path: join(SHOTS, '34-account-login.png') });

    // a pasted wrong code: Claude Code turns it down, the sign-in starts again
    await login.getByLabel('Код со страницы входа').fill('not a code');
    await login.getByRole('button', { name: 'Войти с этим кодом' }).click();
    await expect(login).toContainText('Это не похоже на код');
    await login.getByLabel('Код со страницы входа').fill('wrong-code#wrong-state');
    await login.getByRole('button', { name: 'Войти с этим кодом' }).click();
    await expect(login).toHaveAttribute('data-step', 'error', { timeout: 20_000 });
    await expect(login).toContainText('Claude Code не принял код');
    await expect.poll(() => signWin.isClosed()).toBe(true);
    const reopened = app.waitForEvent('window');
    await loginDlg.getByRole('button', { name: 'Начать вход заново' }).click();
    await expect(login).toHaveAttribute('data-step', 'waiting', { timeout: 20_000 });
    // the window's own «Authorize»: main takes the code from the address, the window closes
    const signWin2 = await reopened;
    await signWin2.locator('#authorize').click();
    await expect(login).toHaveAttribute('data-step', 'done', { timeout: 20_000 });
    await expect(login).toContainText('Вход выполнен: work@example.com, тариф Pro.');
    await expect.poll(() => signWin2.isClosed()).toBe(true);
    await loginDlg.getByRole('button', { name: 'Сделать текущим' }).click();
    await expect(loginDlg).toHaveCount(0);
    await expect(win.getByText('Новые чаты запускаются на аккаунте «Рабочий»')).toBeVisible();
    const work = pane.getByTestId('account-work');
    await expect(work).toContainText('текущий');
    await expect(work).toContainText('work@example.com');
    // the same meters as the status bar, each with its reset time
    await expect(work.locator('[data-limit="5 ч"]')).toHaveText('5 ч3%');
    await expect(work.locator('[data-limit="неделя"]')).toHaveText('неделя12%');
    await expect(work.getByTestId('account-limits')).toHaveText(
      /^5 ч3%сброс (завтра )?в \d\d:\d\dнеделя12%сброс .+ в \d\d:\d\d$/,
    );
    // the warning sign stands on the line of the limit that is running out (main: the week at 81%)
    await expect(main.getByTestId('limit-warning')).toHaveCount(1);
    await expect(work.getByTestId('limit-warning')).toHaveCount(0);
    await expect(main).toContainText('Сделать текущим');
    await win.screenshot({ path: join(SHOTS, '35-accounts.png') });
    await setTheme(win, 'light');
    await win.screenshot({ path: join(SHOTS, '36-accounts-light.png') });
    await setTheme(win, 'dark');

    // name and badge: a free color from the start, the mark and color the user picks
    await expect(work.locator('[data-account-color]')).toHaveText('Р');
    await expect(work.locator('[data-account-color]')).toHaveAttribute('data-account-color', 'violet');
    await expect(main.locator('[data-account-color]')).toHaveAttribute('data-account-color', 'gray');
    await work.getByRole('button', { name: 'Действия с аккаунтом «Рабочий»' }).click();
    await win.getByRole('menuitem', { name: 'Изменить…' }).click();
    const edit = win.getByRole('dialog', { name: 'Аккаунт «Рабочий»' });
    await edit.getByLabel('Буквы на значке').fill('a b');
    await expect(edit.getByText('На значке помещается один или два символа без пробелов.')).toBeVisible();
    await expect(edit.getByRole('button', { name: 'Сохранить' })).toBeDisabled();
    await edit.getByLabel('Буквы на значке').fill('W2');
    await edit.getByRole('radio', { name: 'розовый' }).click();
    await expect(edit.getByRole('radio', { name: 'розовый' })).toHaveAttribute('aria-checked', 'true');
    await edit.getByRole('radio', { name: 'розовый' }).press('ArrowRight');
    await expect(edit.getByRole('radio', { name: 'синий' })).toHaveAttribute('aria-checked', 'true');
    await expect(edit.getByRole('radio', { name: 'синий' })).toBeFocused();
    await win.screenshot({ path: join(SHOTS, '38-account-edit.png') });
    await setTheme(win, 'light');
    await win.screenshot({ path: join(SHOTS, '39-account-edit-light.png') });
    await setTheme(win, 'dark');
    await edit.getByRole('button', { name: 'Сохранить' }).click();
    await expect(edit).toHaveCount(0);
    await expect(work.locator('[data-account-color]')).toHaveText('W2');
    await expect(work.locator('[data-account-color]')).toHaveAttribute('data-account-color', 'indigo');
    const reg = JSON.parse(
      readFileSync(join(fh.home, '.local', 'state', 'claudespace', 'accounts.json'), 'utf8'),
    );
    expect(reg.accounts.work).toMatchObject({ name: 'Рабочий', color: 'indigo', mark: 'W2' });

    // signing in again, in the browser of the VM's desktop (RDP): the fake xdg-open plays it and «authorizes» once
    // ~/.fake-no-authorize is gone; the login then ends by itself, no code to carry
    writeFileSync(join(fh.home, '.fake-no-authorize'), '');
    const opened3 = app.waitForEvent('window');
    await work.getByRole('button', { name: 'Действия с аккаунтом «Рабочий»' }).click();
    await win.getByRole('menuitem', { name: 'Войти' }).click();
    await expect(login).toHaveAttribute('data-step', 'waiting', { timeout: 20_000 });
    const signWin3 = await opened3;
    await loginDlg.getByRole('button', { name: 'Открыть на VM (RDP)' }).click();
    await expect(login).toContainText('На рабочем столе VM (RDP) открыт браузер', { timeout: 20_000 });
    await expect.poll(() => signWin3.isClosed()).toBe(true);
    expect(readFileSync(join(fh.home, '.fake-opened'), 'utf8')).toContain(
      'redirect_uri=http%3A%2F%2Flocalhost%3A45678%2Fcallback',
    );
    await expect(loginDlg.getByRole('button', { name: 'Открыть на VM снова' })).toBeVisible();
    await win.screenshot({ path: join(SHOTS, '37-account-login-vm.png') });
    rmSync(join(fh.home, '.fake-no-authorize'));
    writeFileSync(join(fh.home, '.fake-authorized'), '');
    await expect(login).toHaveAttribute('data-step', 'done', { timeout: 30_000 });
    await expect(login).toContainText('Вход выполнен: work@example.com');
    await loginDlg.getByRole('button', { name: 'Готово' }).click();
    await win.keyboard.press('Escape');

    // the status bar: the current account and a quick switch
    const sw = win.getByTestId('status-account');
    await expect(sw).toHaveAccessibleName('Рабочий');
    await expect(sw.locator('[data-account-color]')).toHaveText('W2');
    await sw.click();
    await win.screenshot({ path: join(ROOT, 'test-results', 'status-account-menu.png') });
    await expect(win.getByRole('menuitem', { name: /Рабочий.*\(выбран\)/ })).toBeVisible();
    await win.getByRole('menuitem', { name: /Основной/ }).click();
    await expect(sw).toHaveAccessibleName('Основной');
    await sw.click();
    await win.getByRole('menuitem', { name: /Рабочий/ }).click();
    await expect(sw).toHaveAccessibleName('Рабочий');

    // a new chat starts on the current account; the dialog offers the other one
    await win.keyboard.press('Control+Shift+T');
    const choice = win.getByRole('radiogroup', { name: 'Аккаунт' });
    await expect(choice.getByRole('radio', { name: 'Рабочий' })).toHaveAttribute('aria-checked', 'true');
    await win.screenshot({ path: join(ROOT, 'test-results', 'new-chat-account.png') });
    await win.getByRole('button', { name: /projects\/Alpha$/ }).click();
    await expect(win.locator('[data-term-state="live"]')).toBeVisible({ timeout: 30_000 });
    const sessions = () => tmux('list-sessions', '-F', '#{session_name} #{@cs_account}').trim().split('\n');
    await expect.poll(() => sessions().some((l) => / work$/.test(l))).toBe(true);
    const sname = sessions()
      .find((l) => / work$/.test(l))
      ?.split(' ')[0] as string;
    // the session row and its tab carry the account's badge
    const badge = { name: 'Аккаунт Claude Code: Рабочий' };
    await expect(win.getByTestId(`session-${sname}`).getByRole('img', badge)).toHaveText('W2');
    await expect(
      win.locator(`[data-tab="${sname}"][aria-selected="true"]`).getByRole('img', badge),
    ).toHaveText('W2');
    // Claude registered for its pane: the bar under the terminal names the account the chat spends. The registered
    // pid is the fake claude itself (a child of the pane's shell), as with the real one: the agent reads the
    // account from that process's CLAUDE_CONFIG_DIR
    const [winId, paneId, panePid] = tmux(
      'list-panes',
      '-t',
      `=${sname}`,
      '-F',
      '#{window_id} #{pane_id} #{pane_pid}',
    )
      .trim()
      .split(' ') as [string, string, string];
    const children = (pid: string): string[] => {
      try {
        return execFileSync('pgrep', ['-P', pid], { encoding: 'utf8' }).trim().split('\n').filter(Boolean);
      } catch {
        return [];
      }
    };
    let claudePid = panePid;
    for (let kids = children(claudePid); kids[0]; kids = children(claudePid)) claudePid = kids[0];
    expect(readFileSync(`/proc/${claudePid}/comm`, 'utf8').trim()).toBe('sleep'); // the fake claude's `exec sleep`
    const procStart = readFileSync(`/proc/${claudePid}/stat`, 'utf8').split(')').pop()?.trim().split(' ')[19];
    writeFileSync(
      join(fh.home, '.claude', 'sessions', `${claudePid}.json`),
      JSON.stringify({
        pid: Number(claudePid),
        sessionId: '22222222-2222-4222-8222-222222222222',
        cwd: fh.alpha,
        procStart,
        status: 'idle',
        statusUpdatedAt: Date.now(),
        tmux: `${sname}:${winId}.${paneId}`,
      }),
    );
    const barAcc = win.getByTestId('claude-bar-account');
    await expect(barAcc).toHaveText('W2Рабочий', { timeout: 15_000 });
    await win.screenshot({ path: join(ROOT, 'test-results', 'account-session.png') });
    await expect
      .poll(() => tmux('capture-pane', '-p', '-t', `=${sname}:`), { timeout: 15_000 })
      .toContain(`cfg=${join(fh.home, '.claude-accounts', 'work')}`);

    // the project panel: «Новый чат» starts on the current account unless another one is picked there (the layout
    // of the test before may come back with «Чаты» open)
    await win.getByRole('tab', { name: 'Проекты' }).click();
    await win.getByTestId('project-Beta').click({ button: 'right' });
    await expect(win.getByRole('menuitem', { name: 'Новый чат на «Рабочий»' })).toBeVisible();
    await expect(win.getByRole('menuitem', { name: 'Новый чат на «Основной»' })).toBeVisible();
    await win.keyboard.press('Escape');
    await win.getByTestId('project-Beta').click();
    const pick = win.getByRole('radiogroup', { name: 'Аккаунт' });
    await expect(pick.getByRole('radio', { name: 'Рабочий' })).toHaveAttribute('aria-checked', 'true');
    await pick.getByRole('radio', { name: 'Основной' }).click();
    await expect(pick.getByRole('radio', { name: 'Основной' })).toHaveAttribute('aria-checked', 'true');
    // the toasts of the switches above would cover the panel's buttons in the picture: they go by themselves
    await expect(win.getByRole('status').filter({ hasText: 'Новые чаты запускаются' })).toHaveCount(0, {
      timeout: 20_000,
    });
    await win.screenshot({ path: join(SHOTS, '40-project-account.png') });
    const before = new Set(sessions().map((l) => l.split(' ')[0]));
    await win.getByTestId('project-new-chat').click();
    await expect.poll(() => sessions().filter((l) => !before.has(l.split(' ')[0])).length).toBe(1);
    const fresh = sessions().find((l) => !before.has(l.split(' ')[0])) as string;
    expect(fresh.split(' ')[1] ?? '').toBe(''); // the main account: no mark, no CLAUDE_CONFIG_DIR
    await expect
      .poll(() => tmux('capture-pane', '-p', '-t', `=${fresh.split(' ')[0]}:`), { timeout: 15_000 })
      .toContain('fake claude');
    expect(tmux('capture-pane', '-p', '-t', `=${fresh.split(' ')[0]}:`)).not.toContain('cfg=');

    // removal: refused while a chat runs on the account, done once it ends
    await win.getByTestId('status-usage').click();
    await win.getByRole('button', { name: 'Аккаунты', exact: true }).click();
    await work.getByRole('button', { name: 'Действия с аккаунтом «Рабочий»' }).click();
    await win.getByRole('menuitem', { name: 'Удалить' }).click();
    await win.getByRole('button', { name: 'Удалить аккаунт' }).click();
    await expect(win.getByText(/запущены чаты: завершите их/)).toBeVisible();
    await expect(work).toBeVisible();
    tmux('kill-session', '-t', `=${sname}`);
    await work.getByRole('button', { name: 'Действия с аккаунтом «Рабочий»' }).click();
    await win.getByRole('menuitem', { name: 'Удалить' }).click();
    await win.getByRole('button', { name: 'Удалить аккаунт' }).click();
    await expect(win.getByText('Аккаунт «Рабочий» удалён')).toBeVisible();
    await expect(work).toHaveCount(0);
    await expect(main).toContainText('текущий');
    expect(readdirSync(join(fh.home, '.claude-accounts'))).toEqual([]);
    // the shared files stay where they were
    expect(readdirSync(join(fh.home, '.claude'))).toContain('sessions');
    expect(errors.filter((e) => !/Autofill|DevTools/.test(e))).toEqual([]);
  } finally {
    await app.close();
    signIn.close();
  }
});

test('projects: rename and move a project folder with its chats (BACKLOG 22)', async () => {
  killTmux();
  const { app, win, errors } = await launch();
  try {
    await expect(win.getByTestId('status-usage')).toBeVisible({ timeout: 30_000 });
    await win.getByRole('tab', { name: 'Проекты' }).click();
    // a session works in the folder: the dialog names it and keeps the button off
    tmux('new-session', '-d', '-s', 'beta-work', '-c', fh.beta);
    await win.getByTestId('project-Beta').click({ button: 'right' });
    await win.getByRole('menuitem', { name: 'Переименовать или перенести…' }).click();
    const dlg = win.getByRole('dialog');
    await expect(dlg).toContainText('Переименовать или перенести проект');
    const field = dlg.getByLabel('Новый путь на VM');
    await expect(field).toHaveValue(fh.beta);
    // the name is selected: typing replaces it and keeps the parent folder
    expect(await field.evaluate((el: HTMLInputElement) => [el.selectionStart, el.selectionEnd])).toEqual([
      fh.beta.length - 'Beta'.length,
      fh.beta.length,
    ]);
    await expect(dlg.getByTestId('move-busy')).toContainText('beta-work');
    await expect(dlg.getByRole('button', { name: 'Перенести' })).toBeDisabled();
    await field.press('End');
    await field.pressSequentially('2');
    await expect(dlg.getByRole('button', { name: 'Переименовать' })).toBeDisabled();
    await win.screenshot({ path: join(SHOTS, '41-project-move-busy.png') });
    await setTheme(win, 'light');
    await win.screenshot({ path: join(SHOTS, '42-project-move-busy-light.png') });
    await setTheme(win, 'dark');
    // the session ends: the dialog sees it on its own
    tmux('kill-session', '-t', '=beta-work');
    await expect(dlg.getByTestId('move-busy')).toHaveCount(0, { timeout: 10_000 });
    await expect(dlg.getByRole('button', { name: 'Переименовать' })).toBeEnabled();
    // a wrong target: the agent's answer under the field, nothing moves
    await field.fill('/tmp/elsewhere');
    await dlg.getByRole('button', { name: 'Перенести' }).click();
    await expect(dlg.getByRole('alert')).toContainText('только внутри домашней папки');
    // into another folder that does not exist yet
    await field.fill('~/work/Beta2');
    await dlg.getByRole('button', { name: 'Перенести' }).click();
    await expect(dlg).toHaveCount(0, { timeout: 30_000 });
    await expect(win.getByText('Проект теперь в home/work/Beta2, с ним 2 чата')).toBeVisible();
    await expect(win.getByTestId('project-home/work/Beta2')).toBeVisible({ timeout: 30_000 });
    await expect(win.getByTestId('project-Beta')).toHaveCount(0);
    const moved = join(fh.home, 'work', 'Beta2');
    const chatsDir = join(fh.home, '.claude', 'projects', moved.replace(/[^A-Za-z0-9]/g, '-'));
    expect(readdirSync(chatsDir).filter((n) => n.endsWith('.jsonl'))).toHaveLength(2);
    expect(readdirSync(join(fh.home, 'projects'))).not.toContain('Beta');
    expect(errors.filter((e) => !/Autofill|DevTools/.test(e))).toEqual([]);
  } finally {
    await app.close();
  }
});

test('projects: groups in the list, by menu and by dragging (BACKLOG 21)', async () => {
  killTmux();
  const { app, win, errors } = await launch();
  const stateFile = join(fh.home, '.local', 'state', 'claudespace', 'project-groups.json');
  try {
    await expect(win.getByTestId('status-usage')).toBeVisible({ timeout: 30_000 });
    await win.getByRole('tab', { name: 'Проекты' }).click();
    await expect(win.getByTestId('group-rest')).toHaveCount(0); // no groups: the plain list
    await win.getByRole('button', { name: 'Создать проект, клонировать или добавить группу' }).click();
    await win.getByRole('menuitem', { name: 'Новая группа…' }).click();
    const dlg = win.getByRole('dialog');
    await expect(dlg).toContainText('Папки на диске остаются на месте');
    await dlg.getByRole('textbox').fill('Игры');
    await dlg.getByRole('button', { name: 'Создать группу' }).click();
    const group = win.getByTestId('group-Игры');
    await expect(group).toContainText('Пусто. Перетащите сюда проект');
    await expect(win.getByTestId('group-rest')).toContainText('Без группы');
    // by the menu
    await win.getByTestId('project-Alpha').click({ button: 'right' });
    await win.getByRole('menuitem', { name: 'В группу «Игры»' }).click();
    await expect(group.getByTestId('project-Alpha')).toBeVisible();
    // by dragging
    await win.getByTestId('project-home').dragTo(group);
    await expect(group.getByTestId('project-home')).toBeVisible();
    await expect(group.getByRole('button', { name: /^Игры/ })).toContainText('2');
    await win.getByTestId('project-Alpha').click();
    await win.screenshot({ path: join(SHOTS, '43-project-groups.png') });
    await setTheme(win, 'light');
    await win.screenshot({ path: join(SHOTS, '44-project-groups-light.png') });
    await setTheme(win, 'dark');
    // collapsed: kept by the agent on the VM
    await group.getByRole('button', { name: /^Игры/ }).click();
    await expect(group.getByTestId('project-Alpha')).toHaveCount(0);
    await expect
      .poll(() => JSON.parse(readFileSync(stateFile, 'utf8')).groups[0].collapsed as boolean)
      .toBe(true);
    // a filter shows the matches inside a collapsed group
    await win.getByRole('textbox', { name: 'Фильтр' }).fill('Alpha');
    await expect(group.getByTestId('project-Alpha')).toBeVisible();
    await expect(group.getByTestId('project-home')).toHaveCount(0);
    await win.getByRole('textbox', { name: 'Фильтр' }).fill('');
    await group.getByRole('button', { name: /^Игры/ }).click();
    // out of the group by dragging onto «Без группы»
    await group.getByTestId('project-home').dragTo(win.getByTestId('group-rest'));
    await expect(win.getByTestId('group-rest').getByTestId('project-home')).toBeVisible();
    // delete: the projects stay in the list
    // the ⋯ shows on hover or keyboard focus, like on rows (under Xvfb Electron has no hover: by keyboard)
    await group.getByRole('button', { name: /^Игры/ }).focus();
    await group.getByRole('button', { name: 'Действия с группой «Игры»' }).click();
    await win.getByRole('menuitem', { name: 'Удалить группу…' }).click();
    await win.getByRole('dialog').getByRole('button', { name: 'Удалить группу' }).click();
    await expect(group).toHaveCount(0);
    await expect(win.getByTestId('project-Alpha')).toBeVisible();
    await expect(win.getByTestId('group-rest')).toHaveCount(0);
    expect(errors.filter((e) => !/Autofill|DevTools/.test(e))).toEqual([]);
  } finally {
    await app.close();
  }
});

test('ui usage stats: clicks, menus, hotkeys and screens counted in ui-stats.json (BACKLOG 26)', async () => {
  killTmux();
  const file = join(ud, 'ui-stats.json');
  rmSync(file, { force: true });
  const d = new Date();
  const day = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  // dev runs do not count unless asked to
  let run = await launch({ CLAUDESPACE_UI_STATS: '1' });
  try {
    const { win, errors } = run;
    await expect(win.getByTestId('status-usage')).toBeVisible({ timeout: 30_000 });
    await win.getByRole('tab', { name: 'Проекты' }).click();
    await win.getByTestId('project-Alpha').click();
    await win.getByTestId('project-Alpha').click({ button: 'right' });
    await win.getByRole('menuitem', { name: 'Переименовать или перенести…' }).click();
    await expect(win.getByRole('dialog')).toBeVisible();
    await win.keyboard.press('Escape');
    await win.keyboard.press('Control+k');
    await expect(win.getByRole('dialog')).toBeVisible();
    await win.keyboard.press('Escape');
    await win.getByRole('button', { name: /^Настройки \(/ }).click();
    await win.getByRole('button', { name: 'О программе' }).click();
    const row = win.locator('[data-settings]').getByText('Статистика нажатий', { exact: true });
    await expect(row).toBeVisible();
    await win.screenshot({ path: join(SHOTS, '45-settings-ui-stats.png') });
    await setTheme(win, 'light');
    await win.screenshot({ path: join(SHOTS, '46-settings-ui-stats-light.png') });
    await setTheme(win, 'dark');
    expect(errors.filter((e) => !/Autofill|DevTools/.test(e))).toEqual([]);
  } finally {
    await run.app.close(); // the counters are written on quit
  }
  const raw = readFileSync(file, 'utf8');
  const data = JSON.parse(raw) as {
    firstSeen: Record<string, string>;
    days: Record<string, Record<string, Record<string, number>>>;
  };
  const today = data.days[day] ?? {};
  expect(today['sidebar.project']?.click).toBeGreaterThanOrEqual(1);
  expect(today['menu.project.rename']?.click).toBe(1);
  expect(today['view.dialog.moveProject']?.open).toBe(1);
  expect(today['cmd.palette']?.hotkey).toBe(1);
  expect(today['view.palette']?.open).toBe(1);
  expect(today['titlebar.settings']?.click).toBe(1);
  expect(today['settings.nav']?.click).toBe(1);
  expect(today['view.settings.about']?.open).toBe(1);
  expect(Object.keys(today).filter((id) => id.startsWith('unlabeled.'))).toEqual([]);
  expect(data.firstSeen['menu.project.rename']).toBe(day);
  expect(data.firstSeen['view.settings.about']).toBe(day);
  expect(data.firstSeen['cmd.settings']).toBe(day);
  // ids and counts only: no project names or paths
  expect(raw).not.toMatch(/Alpha|alpha|\/home|\/tmp/);

  // «Удалить собранное» removes the file; with the setting off nothing more is counted
  run = await launch({ CLAUDESPACE_UI_STATS: '1' });
  try {
    const { win } = run;
    await expect(win.getByTestId('status-usage')).toBeVisible({ timeout: 30_000 });
    await win.getByRole('button', { name: /^Настройки \(/ }).click();
    await win.getByRole('button', { name: 'О программе' }).click();
    await win.getByRole('button', { name: 'Удалить собранное' }).click();
    await win
      .getByRole('dialog', { name: 'Удалить статистику нажатий?' })
      .getByRole('button', { name: 'Удалить' })
      .click();
    await expect.poll(() => existsSync(file)).toBe(false);
    await win.locator('input[data-ui="settings.about.uiStats"]').uncheck();
    await win.keyboard.press('Escape');
    await win.getByTestId('project-Alpha').click();
  } finally {
    await run.app.close();
  }
  // the click that turned it off is the last one counted; the catalog is announced again after the reset
  const after = JSON.parse(readFileSync(file, 'utf8')) as typeof data;
  expect(Object.keys(after.days[day] ?? {}).sort()).toEqual(['settings.about.uiStats']);
  expect(after.firstSeen['sidebar.project']).toBe(day);
  const settings = JSON.parse(readFileSync(join(ud, 'settings.json'), 'utf8')) as {
    uiStats?: { enabled: boolean };
  };
  expect(settings.uiStats?.enabled).toBe(false);
});
