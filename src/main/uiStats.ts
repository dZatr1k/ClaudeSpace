// UI usage stats (BACKLOG 26): counters kept in memory and written to userData/ui-stats.json once a minute and on
// quit. Nothing leaves this PC; stage 2 reads the file over SSH.
import { existsSync, readFileSync, renameSync, rmSync } from 'node:fs';
import { atomicWrite } from './store';
import { UI_ID_MAX, UI_ID_RE, UI_SOURCES } from '../shared/uiStats';
import type { UiSource, UiStatsFile } from '../shared/uiStats';

/** a guard against a runaway renderer: distinct ids per day and ids remembered in firstSeen */
const MAX_IDS = 3000;

export function localDay(d: Date): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

export function validUiId(id: string): boolean {
  return id.length <= UI_ID_MAX && UI_ID_RE.test(id);
}

function parse(raw: unknown): UiStatsFile | null {
  if (!raw || typeof raw !== 'object') return null;
  const o = raw as Partial<UiStatsFile>;
  if (o.version !== 1 || typeof o.firstSeen !== 'object' || typeof o.days !== 'object') return null;
  if (!o.firstSeen || !o.days) return null;
  return { version: 1, app: typeof o.app === 'string' ? o.app : '', firstSeen: o.firstSeen, days: o.days };
}

export interface UiStatsOptions {
  file: string;
  appVersion: string;
  /** collect now: the setting is on and this build collects (packaged, or CLAUDESPACE_UI_STATS=1) */
  enabled: () => boolean;
  now?: () => Date;
  log?: (s: string) => void;
}

export class UiStats {
  private data: UiStatsFile;
  private dirty = false;
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor(private o: UiStatsOptions) {
    this.data = this.load();
  }

  private empty(): UiStatsFile {
    return { version: 1, app: this.o.appVersion, firstSeen: {}, days: {} };
  }

  private load(): UiStatsFile {
    if (!existsSync(this.o.file)) return this.empty();
    try {
      const d = parse(JSON.parse(readFileSync(this.o.file, 'utf8')));
      if (d) return d;
    } catch {
      // unreadable: set aside below
    }
    // keep a broken file for a look instead of overwriting it
    try {
      renameSync(this.o.file, `${this.o.file}.bad`);
    } catch {
      // nothing to keep
    }
    this.o.log?.('[ui-stats] unreadable ui-stats.json set aside as ui-stats.json.bad');
    return this.empty();
  }

  private day(): string {
    return localDay(this.o.now?.() ?? new Date());
  }

  hit(id: string, source: UiSource): void {
    if (!this.o.enabled() || !validUiId(id) || !UI_SOURCES.includes(source)) return;
    const day = (this.data.days[this.day()] ??= {});
    if (!day[id] && Object.keys(day).length >= MAX_IDS) return;
    const c = (day[id] ??= {});
    c[source] = (c[source] ?? 0) + 1;
    this.dirty = true;
  }

  /** ids present in this build: remember the day each one first showed up */
  known(ids: readonly string[]): void {
    if (!this.o.enabled()) return;
    const day = this.day();
    let count = Object.keys(this.data.firstSeen).length;
    for (const id of ids) {
      if (!validUiId(id) || this.data.firstSeen[id]) continue;
      if (count >= MAX_IDS) break;
      this.data.firstSeen[id] = day;
      count++;
      this.dirty = true;
    }
  }

  /** forget everything and remove the file */
  reset(): void {
    this.data = this.empty();
    this.dirty = false;
    try {
      rmSync(this.o.file, { force: true });
    } catch (e) {
      this.o.log?.(`[ui-stats] reset: ${(e as Error).message}`);
    }
  }

  flush(): void {
    if (!this.dirty) return;
    this.data.app = this.o.appVersion;
    try {
      atomicWrite(this.o.file, JSON.stringify(this.data));
      this.dirty = false;
    } catch (e) {
      this.o.log?.(`[ui-stats] write failed: ${(e as Error).message}`);
    }
  }

  start(intervalMs = 60_000): void {
    this.timer ??= setInterval(() => this.flush(), intervalMs);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.flush();
  }

  /** for tests */
  snapshot(): UiStatsFile {
    return structuredClone(this.data);
  }
}
