// UI usage stats (BACKLOG 26): which buttons, menu items, commands and screens get used, counted per day on this PC.
// Only ids and counts: no project names, paths, chat titles or times.

/** `area.element`, e.g. `sidebar.newChat`, `menu.project.rename`, `cmd.term.find`, `view.settings.about` */
export const UI_ID_RE = /^[a-z][A-Za-z0-9]*(\.[A-Za-z0-9_-]+)+$/;
export const UI_ID_MAX = 120;

/** how the element was used: a click (or Enter/Space on it), the palette, a hotkey, Ctrl+wheel, a screen opened */
export const UI_SOURCES = ['click', 'palette', 'hotkey', 'wheel', 'open'] as const;
export type UiSource = (typeof UI_SOURCES)[number];

/** userData/ui-stats.json */
export interface UiStatsFile {
  version: 1;
  /** the app version that wrote the file last */
  app: string;
  /** the day each id was first known to this installation (present in the build or seen in the palette) */
  firstSeen: Record<string, string>;
  /** day (local, YYYY-MM-DD) → id → source → count */
  days: Record<string, Record<string, Partial<Record<UiSource, number>>>>;
}
