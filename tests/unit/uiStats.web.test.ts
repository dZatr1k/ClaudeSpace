// BACKLOG 26: screens and panels counted as views.
import { describe, expect, it } from 'vitest';
import { UI_ID_RE } from '../../src/shared/uiStats';
import { VIEW_IDS, openViews } from '../../src/renderer/lib/uiStats';
import { useUi } from '../../src/renderer/stores/ui';

describe('ui stats views', () => {
  it('every view id has the id form and appears once', () => {
    expect(new Set(VIEW_IDS).size).toBe(VIEW_IDS.length);
    expect(VIEW_IDS.filter((id) => !UI_ID_RE.test(id))).toEqual([]);
    expect(VIEW_IDS).toContain('view.settings.about');
    expect(VIEW_IDS).toContain('view.dialog.moveProject');
  });

  it('openViews lists what is open, and every id it gives is in the catalog', () => {
    const base = useUi.getState();
    const s = {
      ...base,
      palette: true,
      settingsOpen: 'about' as const,
      dialog: { kind: 'moveProject' as const, path: '/home/x/alpha' },
      layout: { ...base.layout, rightOpen: true, rightTab: 'git' as const, sidebarOpen: false },
    };
    const v = [...openViews(s)];
    expect(v.sort()).toEqual([
      'view.dialog.moveProject',
      'view.palette',
      'view.right.git',
      'view.settings.about',
    ]);
    for (const id of v) expect(VIEW_IDS).toContain(id);
  });
});
