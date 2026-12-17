// BACKLOG 26: every control of the window carries a usage stats id, and the ids are unique literals.
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { scanUi, uiCatalog } from '../../scripts/uiCatalog';
import { UI_ID_MAX, UI_ID_RE } from '../../src/shared/uiStats';

const dir = resolve(__dirname, '../../src/renderer');
const scan = scanUi(dir);

describe('ui catalog', () => {
  it('every button, toggle, checkbox and palette item has data-ui', () => {
    expect(scan.missing).toEqual([]);
  });

  it('ids are literals: a template cannot get into the catalog', () => {
    expect(scan.dynamic).toEqual([]);
  });

  it('ids have the area.element form and leave the runtime prefixes alone', () => {
    const bad = scan.ids.filter(
      (x) => x.id.length > UI_ID_MAX || !UI_ID_RE.test(x.id) || /^(cmd|view|unlabeled)\./.test(x.id),
    );
    expect(bad).toEqual([]);
  });

  it('ids do not repeat', () => {
    const seen = new Map<string, string>();
    const dup: string[] = [];
    for (const x of scan.ids) {
      const prev = seen.get(x.id);
      if (prev) dup.push(`${x.id}: ${prev}, ${x.at}`);
      else seen.set(x.id, x.at);
    }
    expect(dup).toEqual([]);
  });

  it('the catalog holds the known ids', () => {
    const ids = uiCatalog(dir);
    expect(ids).toContain('menu.project.rename');
    expect(ids).toContain('palette.project');
    expect(ids.length).toBeGreaterThan(150);
  });
});
