// BACKLOG 26: UI usage counters in main (userData/ui-stats.json).
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { UiStats, localDay } from '../../src/main/uiStats';
import type { UiStatsFile } from '../../src/shared/uiStats';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function make(opts: { enabled?: () => boolean; now?: () => Date } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'cs-uistats-'));
  dirs.push(dir);
  const file = join(dir, 'ui-stats.json');
  const st = new UiStats({ file, appVersion: '9.9.9', enabled: opts.enabled ?? (() => true), now: opts.now });
  return { st, file, dir };
}

const day = (y: number, m: number, d: number) => new Date(y, m - 1, d, 12);

describe('UiStats', () => {
  it('counts per day, id and source, and writes on flush', () => {
    let now = day(2026, 12, 17);
    const { st, file } = make({ now: () => now });
    st.hit('sidebar.project', 'click');
    st.hit('sidebar.project', 'click');
    st.hit('cmd.palette', 'hotkey');
    now = day(2026, 12, 18);
    st.hit('sidebar.project', 'click');
    expect(existsSync(file)).toBe(false); // nothing on disk until a flush
    st.flush();
    const data = JSON.parse(readFileSync(file, 'utf8')) as UiStatsFile;
    expect(data.app).toBe('9.9.9');
    expect(data.days).toEqual({
      '2026-12-17': { 'sidebar.project': { click: 2 }, 'cmd.palette': { hotkey: 1 } },
      '2026-12-18': { 'sidebar.project': { click: 1 } },
    });
  });

  it('keeps counting on top of the file from the last run', () => {
    const { st, file } = make({ now: () => day(2026, 12, 17) });
    st.hit('titlebar.settings', 'click');
    st.stop();
    const again = new UiStats({
      file,
      appVersion: '9.9.10',
      enabled: () => true,
      now: () => day(2026, 12, 17),
    });
    again.hit('titlebar.settings', 'click');
    again.flush();
    const data = JSON.parse(readFileSync(file, 'utf8')) as UiStatsFile;
    expect(data.days['2026-12-17']?.['titlebar.settings']).toEqual({ click: 2 });
    expect(data.app).toBe('9.9.10');
  });

  it('remembers the first day an id was known and never moves it', () => {
    let now = day(2026, 12, 17);
    const { st } = make({ now: () => now });
    st.known(['sidebar.project', 'view.palette']);
    now = day(2026, 12, 20);
    st.known(['sidebar.project', 'menu.project.rename']);
    expect(st.snapshot().firstSeen).toEqual({
      'sidebar.project': '2026-12-17',
      'view.palette': '2026-12-17',
      'menu.project.rename': '2026-12-20',
    });
  });

  it('takes only ids of the area.element form: no names, paths or text', () => {
    const { st } = make();
    for (const id of [
      'Alpha',
      'sidebar',
      'sidebar.project /home/x',
      'p:/home/x/alpha',
      'a.' + 'b'.repeat(200),
    ]) {
      st.hit(id, 'click');
    }
    st.known(['/home/x', 'chat title.here']);
    st.hit('sidebar.project', 'bogus' as never);
    const s = st.snapshot();
    expect(s.days).toEqual({});
    expect(s.firstSeen).toEqual({});
  });

  it('counts nothing while off', () => {
    let on = false;
    const { st, file } = make({ enabled: () => on });
    st.hit('sidebar.project', 'click');
    st.known(['sidebar.project']);
    st.stop();
    expect(existsSync(file)).toBe(false);
    on = true;
    st.hit('sidebar.project', 'click');
    expect(Object.keys(st.snapshot().days)).toHaveLength(1);
  });

  it('reset forgets everything and removes the file', () => {
    const { st, file } = make();
    st.hit('sidebar.project', 'click');
    st.known(['sidebar.project']);
    st.flush();
    expect(existsSync(file)).toBe(true);
    st.reset();
    expect(existsSync(file)).toBe(false);
    st.flush();
    expect(existsSync(file)).toBe(false);
    expect(st.snapshot()).toEqual({ version: 1, app: '9.9.9', firstSeen: {}, days: {} });
  });

  it('sets a broken file aside instead of overwriting it', () => {
    const { dir, file } = make();
    writeFileSync(file, '{ not json');
    const st = new UiStats({ file, appVersion: '1', enabled: () => true });
    expect(existsSync(join(dir, 'ui-stats.json.bad'))).toBe(true);
    st.hit('sidebar.project', 'click');
    st.flush();
    expect(JSON.parse(readFileSync(file, 'utf8')).version).toBe(1);
  });

  it('localDay is the local calendar day', () => {
    expect(localDay(new Date(2026, 0, 5, 23, 59))).toBe('2026-01-05');
  });
});
