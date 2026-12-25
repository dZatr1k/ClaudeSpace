// The one timer that turns «busy» icons: steps, and no work while nobody can see them.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { startSpinner } from '../../src/renderer/lib/spinner';

const icon = () => {
  const angles: string[] = [];
  return { angles, style: { setProperty: (_name: string, v: string) => angles.push(v) } };
};

describe('spinner', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it('turns every icon together, a full turn in 1.2 s', () => {
    const icons = [icon()];
    const doc = { hidden: false, getElementsByClassName: () => icons };
    const stop = startSpinner(doc as never, { matches: false });
    vi.advanceTimersByTime(300);
    expect(icons[0]!.angles).toEqual(['30deg', '60deg', '90deg']);
    icons.push(icon()); // appeared later: joins at the common angle
    vi.advanceTimersByTime(900);
    expect(icons[1]!.angles.at(-1)).toBe('0deg');
    expect(icons[0]!.angles).toHaveLength(12);
    stop();
    vi.advanceTimersByTime(1000);
    expect(icons[0]!.angles).toHaveLength(12);
  });

  it('stands still in a hidden window and with reduced motion', () => {
    const i = icon();
    const doc = { hidden: true, getElementsByClassName: () => [i] };
    const reduced = { matches: false };
    startSpinner(doc as never, reduced);
    vi.advanceTimersByTime(500);
    doc.hidden = false;
    reduced.matches = true;
    vi.advanceTimersByTime(500);
    expect(i.angles).toEqual([]);
    reduced.matches = false;
    vi.advanceTimersByTime(100);
    expect(i.angles).toEqual(['30deg']);
  });
});
