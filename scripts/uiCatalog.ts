// UI usage stats (BACKLOG 26): the catalog of element ids, read from the renderer's source at build time
// (electron.vite.config.ts → `virtual:ui-catalog`) and checked by tests/unit/uiCatalog.node.test.ts.
//
// An id is a literal in one of three forms: `data-ui="area.element"` on a control, `ui="area.element"` on a component
// that passes it on (Toggle, Choice), `uiId: 'area.element'` in a menu item or a table rendered by map().
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

/** the controls that must carry an id; besides them any element with a click handler (a list row) */
const CONTROLS = ['button', 'Button', 'IconButton', 'Toggle', 'Choice', 'Cmdk.Item', 'input'];
const TAG_RE = /(?<![\w.])<([A-Za-z][\w.]*)\b/g;
/** data-ui="…"; ui="…" and uiOpen="…" props of components that pass them on; uiId: '…' in menu items and tables */
const ID_RES = [/\sdata-ui="([^"]*)"/g, /\sui[A-Z]?[a-z]*="([^"]*)"/g, /\buiId: '([^']*)'/g];
/** dev-only files that are not part of the app window */
const SKIP = ['splash/preview.tsx'];

export interface UiScan {
  /** literal ids with where they are */
  ids: { id: string; at: string }[];
  /** controls without an id, as file:line */
  missing: string[];
  /** ids built at run time from a template: the catalog cannot see them */
  dynamic: string[];
}

function files(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...files(p));
    else if (/\.tsx?$/.test(name) && !name.endsWith('.d.ts')) out.push(p);
  }
  return out;
}

const lineOf = (src: string, i: number) => src.slice(0, i).split('\n').length;

/** the text of a JSX opening tag from its `<`: up to the `>` outside braces and strings */
function tagAt(src: string, start: number): string {
  let depth = 0;
  let quote: string | null = null;
  for (let i = start + 1; i < src.length; i++) {
    const c = src[i];
    if (quote) {
      if (c === '\\') i++;
      else if (c === quote) quote = null;
      continue;
    }
    if (c === '"' || c === "'" || c === '`') quote = c;
    else if (c === '{') depth++;
    else if (c === '}') depth--;
    else if (c === '>' && depth === 0) return src.slice(start, i + 1);
  }
  return src.slice(start);
}

export function scanUi(rendererDir: string): UiScan {
  const scan: UiScan = { ids: [], missing: [], dynamic: [] };
  for (const file of files(rendererDir)) {
    const rel = relative(rendererDir, file).replaceAll('\\', '/');
    if (SKIP.includes(rel)) continue;
    const src = readFileSync(file, 'utf8');
    for (const re of ID_RES) {
      for (const m of src.matchAll(re))
        scan.ids.push({ id: m[1] ?? '', at: `${rel}:${lineOf(src, m.index)}` });
    }
    for (const m of src.matchAll(/\bdata-ui=\{`/g)) scan.dynamic.push(`${rel}:${lineOf(src, m.index)}`);
    if (!file.endsWith('.tsx')) continue;
    for (const m of src.matchAll(TAG_RE)) {
      const name = m[1] ?? '';
      const control = CONTROLS.includes(name);
      if (!control && !/^[a-z]/.test(name)) continue;
      const tag = tagAt(src, m.index);
      if (!control && !/\son(Click|DoubleClick)=/.test(tag)) continue;
      if (name === 'input' && !/type="(checkbox|radio)"/.test(tag)) continue;
      // a component's own element gets the id from its props ({...rest}, data-ui={ui})
      if (/\s(data-ui|ui)=|\sdata-ui-counted\b|\{\.\.\.\w+\}/.test(tag)) continue;
      scan.missing.push(`${rel}:${lineOf(src, m.index)}`);
    }
  }
  return scan;
}

/** the sorted unique ids for the app */
export function uiCatalog(rendererDir: string): string[] {
  return [...new Set(scanUi(rendererDir).ids.map((x) => x.id))].sort();
}
