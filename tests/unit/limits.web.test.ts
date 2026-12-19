import { describe, expect, it } from 'vitest';
import type { LimitItem, Limits } from '../../src/shared/model';
import {
  formatLeftMs,
  formatStamp,
  formatWhen,
  planLabel,
  resetText,
  sessionReset,
  shown,
  statusLimits,
} from '../../src/renderer/lib/limits';

const now = new Date(2026, 11, 13, 20, 40, 0).getTime(); // Sun 13 Dec 2026 20:40 local
const at = (d: number, h: number, m = 0) => new Date(2026, 11, d, h, m).getTime();

const item = (x: Partial<LimitItem>): LimitItem => ({
  kind: 'session',
  group: 'session',
  percent: 7,
  resetsAt: at(14, 1),
  severity: 'normal',
  active: true,
  scope: null,
  ...x,
});

const limits = (items: LimitItem[], extra: Partial<Limits> = {}): Limits => ({
  ok: true,
  plan: 'pro',
  tier: 'default_claude_ai',
  items,
  at: now - 60_000,
  checkedAt: now - 60_000,
  ...extra,
});

describe('limits: reset time', () => {
  it('today, tomorrow, yesterday, later', () => {
    expect(formatWhen(at(13, 23, 5), now)).toBe('в 23:05');
    expect(formatWhen(at(14, 1), now)).toBe('завтра в 01:00');
    expect(formatWhen(at(12, 7), now)).toBe('вчера в 07:00');
    expect(formatWhen(at(15, 7), now)).toBe('вт 15 дек. в 07:00');
  });
  it('time left', () => {
    expect(formatLeftMs(30_000)).toBe('1 мин');
    expect(formatLeftMs(45 * 60_000)).toBe('45 мин');
    expect(formatLeftMs((4 * 60 + 20) * 60_000)).toBe('4 ч 20 мин');
    expect(formatLeftMs((34 * 60 + 20) * 60_000)).toBe('1 д 10 ч');
  });
  it('data stamp', () => {
    expect(formatStamp(at(13, 20, 39), now)).toBe('20:39');
    expect(formatStamp(at(12, 14, 20), now)).toBe('14:20 вчера');
    expect(formatStamp(at(10, 9, 5), now)).toBe('09:05, 10 дек.');
  });
  it('reset text, and a limit whose reset has passed shows 0%', () => {
    expect(resetText(shown(item({}), now), now)).toBe('сброс завтра в 01:00, через 4 ч 20 мин');
    expect(resetText(shown(item({}), now), now, false)).toBe('сброс завтра в 01:00');
    const old = shown(item({ percent: 96, severity: 'critical', resetsAt: at(13, 19) }), now);
    expect([old.percent, old.severity, old.reset]).toEqual([0, 'normal', true]);
    expect(resetText(old, now)).toBe('сброшен в 19:00');
    expect(resetText(shown(item({ resetsAt: null }), now), now)).toBe('');
  });
});

describe('limits: labels', () => {
  it('known kinds and unknown ones', () => {
    expect(shown(item({}), now).label).toBe('Окно 5 часов');
    expect(shown(item({ kind: 'weekly_opus', group: 'weekly' }), now).label).toBe('Неделя, Opus');
    expect(shown(item({ kind: 'weekly_cowork_x' }), now).label).toBe('weekly cowork x');
  });
  it('plan', () => {
    expect(planLabel('pro', 'default_claude_ai')).toBe('Pro');
    expect(planLabel('max', 'default_claude_max_20x')).toBe('Max 20x');
    expect(planLabel(null, null)).toBeNull();
  });
});

describe('limits: status bar', () => {
  it('5-hour window and the fullest weekly limit, the worst severity', () => {
    const s = statusLimits(
      limits([
        item({}),
        item({ kind: 'weekly_all', group: 'weekly', percent: 41, resetsAt: at(15, 7) }),
        item({
          kind: 'weekly_opus',
          group: 'weekly',
          percent: 82.4,
          severity: 'warning',
          resetsAt: at(15, 7),
        }),
      ]),
      now,
    );
    expect(s?.text).toBe('5 ч: 7% · неделя: 82%');
    expect(s?.bars).toEqual([
      { label: '5 ч', percent: 7, severity: 'normal', reset: 'сброс завтра в 01:00' },
      { label: 'неделя', percent: 82.4, severity: 'warning', reset: 'сброс вт 15 дек. в 07:00' },
    ]);
    expect(s?.severity).toBe('warning');
    expect(s?.tip.split('\n')).toEqual([
      'Лимиты подписки Pro, обновлено в 20:39:',
      'Окно 5 часов: 7%, сброс завтра в 01:00',
      'Неделя, все модели: 41%, сброс вт 15 дек. в 07:00',
      'Неделя, Opus: 82%, сброс вт 15 дек. в 07:00',
    ]);
  });
  it('nothing to show: null, the bar falls back to ccusage', () => {
    expect(statusLimits(null, now)).toBeNull();
    expect(statusLimits(limits([], { ok: false, error: 'no_login', at: null }), now)).toBeNull();
  });
  it('an old snapshot says why it is old', () => {
    const s = statusLimits(limits([item({})], { ok: false, error: 'expired' }), now);
    expect(s?.text).toBe('5 ч: 7%');
    expect(s?.bars).toHaveLength(1);
    expect(s?.tip).toMatch(/Токен входа Claude Code истёк/);
  });
  it('exact reset of the 5-hour window, only while it is ahead', () => {
    expect(sessionReset(limits([item({})]), now)).toBe(at(14, 1));
    expect(sessionReset(limits([item({ resetsAt: at(13, 19) })]), now)).toBeNull();
    expect(sessionReset(null, now)).toBeNull();
  });
});
