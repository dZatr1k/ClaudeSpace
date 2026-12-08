// The terminal of the open chat: one xterm attached to a tmux session over the bridge. Same channel rules as the
// desktop controller (renderer/components/Terminal/controller.ts): acks for flow control, input only while the
// channel is live, reattach after a reconnect. Phone specifics: the soft keyboard opens only in direct typing mode,
// text from the input field goes in as a bracketed paste, the tmux status line is cut off to save rows, a swipe
// scrolls the chat (wheel steps for tmux with `mouse on`, else tmux copy-mode through the agent: the phone's terminal
// shows tmux's screen and keeps no history), and a menu Claude Code shows on screen becomes answer buttons.
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { Unicode11Addon } from '@xterm/addon-unicode11';
import { WebLinksAddon } from '@xterm/addon-web-links';
import { create } from 'zustand';
import { useConn } from '../renderer/stores/conn';
import { useData } from '../renderer/stores/data';
import { terminalFontFamily, terminalTheme } from '../renderer/theme/terminalThemes';
import { agent, invoke, on } from './bridge';
import { ctrlChar, keySeq, menuOptions, pasteSeq, wheelDownOf, wheelReport } from './keys';
import type { KeyId, MenuOption } from './keys';
import { m } from './strings';
import { useApp } from './store';

export type TermState = 'connecting' | 'live' | 'detached' | 'ended' | 'offline' | 'error';

interface TermStore {
  state: TermState;
  error: string | null;
  /** Ctrl from the key row: the next key goes with Ctrl */
  ctrl: boolean;
  /** the soft keyboard types into the terminal itself instead of the input field */
  direct: boolean;
  /** the key row is shown (a per-phone choice, remembered) */
  keys: boolean;
  /** the menu Claude Code shows now (permission prompt, question); [] when none */
  menu: MenuOption[];
  /** the chat is scrolled up (wheel steps or tmux copy-mode): input brings it back to the bottom first */
  scrolled: boolean;
  set(p: Partial<TermStore>): void;
}

const KEYS_PREF = 'cs.keyRow';

function savedKeys(): boolean {
  try {
    return localStorage.getItem(KEYS_PREF) === '1';
  } catch {
    return false;
  }
}

export const useTerm = create<TermStore>((set) => ({
  state: 'connecting',
  error: null,
  ctrl: false,
  direct: false,
  keys: savedKeys(),
  menu: [],
  scrolled: false,
  set: (p) => set(p),
}));

export function setKeys(keys: boolean): void {
  useTerm.getState().set({ keys });
  try {
    localStorage.setItem(KEYS_PREF, keys ? '1' : '0');
  } catch {
    /* private storage off: the choice lasts until the app closes */
  }
}

interface Current {
  tabId: string;
  session: string;
  term: Terminal;
  fit: FitAddon;
  host: HTMLElement;
  ackBytes: number;
  ackTimer: number | null;
  opening: boolean;
  /** scroll lines waiting to be sent (+: older), and the request in flight */
  scrollPending: number;
  scrolling: boolean;
  /** wheel steps up not yet taken back, and the last step up as xterm reported it (to send the same steps down) */
  wheelUp: number;
  wheelSeq: string | null;
  menuTimer: number | null;
  /** when fit() last changed the terminal's size (ms) */
  resizedAt: number;
  /** tmux rows below the text and the cursor, blank: the answer buttons cover them first */
  blankRows: number;
  dispose: (() => void)[];
}

let cur: Current | null = null;
const ACK_BATCH = 64 * 1024;
/** wheel steps «Вниз» sends back at most: Claude Code scrolls one line per step inside tmux */
const WHEEL_MAX = 1500;
const FONT_SAMPLE = 'AaWwMm@#0 ЖжЯяЩщ ─│┌';
/** after a resize Claude Code clears the screen and draws it again: a menu missing this soon may be coming back */
const REDRAW_GRACE = 1000;

function options() {
  const s = useApp.getState().settings?.appearance;
  return {
    fontFamily: terminalFontFamily('JetBrains Mono'),
    fontSize: s?.fontSize ?? 12,
    lineHeight: 1.15,
    theme: terminalTheme(useApp.getState().dark),
  };
}

/** xterm measures the cell once: load the bundled font first, or the cell is measured with a fallback */
export async function loadTermFont(): Promise<void> {
  const px = options().fontSize;
  const loads = [`${px}px "JetBrains Mono"`, `bold ${px}px "JetBrains Mono"`].map((f) =>
    document.fonts.load(f, FONT_SAMPLE).catch(() => []),
  );
  await Promise.race([Promise.all(loads), new Promise((r) => window.setTimeout(r, 2000))]);
}

const setState = (state: TermState, error: string | null = null) => useTerm.getState().set({ state, error });

/** input, wheel steps and leaving the history go out in the order they were made */
let queue: Promise<void> = Promise.resolve();

function enqueue(step: () => Promise<unknown>): Promise<void> {
  queue = queue.then(step).then(
    () => undefined,
    () => undefined,
  );
  return queue;
}

function send(c: Current, data: string): void {
  void enqueue(() => invoke('term.write', { tabId: c.tabId, data }));
}

function write(data: string): void {
  if (!cur || useTerm.getState().state !== 'live') return;
  const c = cur;
  if (useTerm.getState().scrolled) leaveHistory(c);
  send(c, data);
}

/** Back to the bottom, queued ahead of whatever is sent next: the wheel steps go back down (an app that takes the
 * mouse, such as Claude Code's fullscreen mode, scrolls its own view) and tmux copy-mode ends. */
function leaveHistory(c: Current): Promise<void> {
  c.scrollPending = 0;
  useTerm.getState().set({ scrolled: false });
  if (c.wheelUp && c.wheelSeq) send(c, wheelDownOf(c.wheelSeq).repeat(c.wheelUp));
  c.wheelUp = 0;
  return enqueue(() => agent('pane_scroll', { session: c.session, action: 'cancel' }));
}

/** «Вниз»: the chat is live again */
export function toBottom(): Promise<void> {
  return cur ? leaveHistory(cur) : Promise.resolve();
}

/** A wheel step xterm reported for the pane (a swipe or a mouse wheel): sent as is, counted for «Вниз». */
function wheelStep(c: Current, data: string, dir: 'up' | 'down'): void {
  if (useTerm.getState().state !== 'live') return;
  if (dir === 'up') {
    c.wheelUp = Math.min(WHEEL_MAX, c.wheelUp + 1);
    c.wheelSeq = data;
  } else {
    c.wheelUp = Math.max(0, c.wheelUp - 1);
  }
  useTerm.getState().set({ scrolled: c.wheelUp > 0 });
  send(c, data);
}

/** tmux copy-mode through the agent (tmux without `mouse on`). lines > 0: older (the finger moves down), < 0: newer.
 * Requests are merged while one is in flight. */
export function scrollBy(lines: number): void {
  const c = cur;
  if (!c || !lines || useTerm.getState().state !== 'live') return;
  c.scrollPending += lines;
  if (c.scrolling) return;
  const flush = async () => {
    while (c.scrollPending && cur === c) {
      const n = c.scrollPending;
      c.scrollPending = 0;
      if (n < 0 && !useTerm.getState().scrolled) continue; // already at the bottom
      try {
        const r = await agent('pane_scroll', {
          session: c.session,
          action: n > 0 ? 'up' : 'down',
          lines: Math.min(500, Math.abs(n)),
        });
        useTerm.getState().set({ scrolled: r.inMode });
      } catch {
        break;
      }
    }
    c.scrolling = false;
  };
  c.scrolling = true;
  void flush();
}

/** the height of a terminal row in CSS px, 0 before the first render */
function cellHeight(term: Terminal): number {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return ((term as any)._core?._renderService?.dimensions?.css?.cell?.height as number | undefined) ?? 0;
}

/** the answer buttons' height (0: none); they cover the bottom of the terminal */
let answersPx = 0;

export function setAnswersHeight(px: number): void {
  answersPx = px;
  if (cur) lift(cur);
}

/** The answer buttons cover the bottom of the terminal, and tmux keeps its size: a resize makes Claude Code clear the
 * screen and draw it again, a menu read in between hid the buttons, the terminal grew back, and the buttons came and
 * went in a loop. The terminal moves up only as far as needed to keep its text and cursor above the buttons: blank rows
 * at the bottom give way first, then the top rows, the way tmux shrinks a pane. */
function lift(c: Current): void {
  const el = c.term.element;
  let px = 0;
  if (answersPx && el) {
    const hide = hiddenStatus();
    const pad = parseFloat(getComputedStyle(el).paddingTop) || 0;
    const textBottom = pad + (c.term.rows - hide.lines - c.blankRows) * cellHeight(c.term);
    px = Math.max(0, Math.ceil(textBottom - (c.host.clientHeight - answersPx)));
  }
  c.host.style.transform = px ? `translateY(${-px}px)` : '';
}

/** The screen after output settles: the menu on it and the blank rows at the bottom. A menu gone right after a resize
 * (the keyboard, a turn of the phone) keeps its buttons until the redraw had its time, then the screen is read again. */
function readScreen(c: Current, delay = 120): void {
  if (c.menuTimer) window.clearTimeout(c.menuTimer);
  c.menuTimer = window.setTimeout(() => {
    c.menuTimer = null;
    const buf = c.term.buffer.active;
    const lines: string[] = [];
    for (let y = buf.viewportY; y < buf.viewportY + c.term.rows; y++)
      lines.push(buf.getLine(y)?.translateToString(true) ?? '');
    const hide = hiddenStatus();
    const first = hide.top ? hide.lines : 0;
    const end = hide.top ? lines.length : lines.length - hide.lines;
    let last = Math.min(Math.max(buf.cursorY, first), end - 1);
    for (let y = end - 1; y > last; y--)
      if (lines[y]!.trim()) {
        last = y;
        break;
      }
    c.blankRows = Math.max(0, end - 1 - last);
    lift(c);
    const menu = menuOptions(lines);
    const prev = useTerm.getState().menu;
    const wait = c.resizedAt + REDRAW_GRACE - Date.now();
    if (!menu.length && prev.length && wait > 0) return readScreen(c, wait);
    if (JSON.stringify(menu) !== JSON.stringify(prev)) useTerm.getState().set({ menu });
  }, delay);
}

/** Scroll the chat by lines (> 0: older), at a point on the terminal. When tmux asks for the mouse (`mouse on`), xterm
 * reports wheel steps, the way a mouse wheel scrolls the chat on the PC, and tmux decides: an app that takes the mouse
 * gets them (Claude Code's fullscreen mode draws on the alternate screen and leaves tmux no history to scroll),
 * otherwise tmux scrolls its own history in copy-mode. Without the mouse: copy-mode through the agent. */
function scrollAt(c: Current, lines: number, x: number, y: number): void {
  const el = c.term.element;
  if (c.term.modes.mouseTrackingMode === 'none' || !el) return scrollBy(lines);
  for (let i = 0; i < Math.abs(lines); i++)
    el.dispatchEvent(
      new WheelEvent('wheel', {
        deltaY: lines > 0 ? -1 : 1,
        deltaMode: WheelEvent.DOM_DELTA_LINE,
        clientX: x,
        clientY: y,
        bubbles: true,
        cancelable: true,
      }),
    );
}

/** A swipe on the terminal scrolls the chat instead of reaching xterm, which would turn it into arrow keys (in
 * tmux's alternate screen) and walk Claude Code's prompt history. A tap without movement still focuses it. */
function wireGestures(c: Current): () => void {
  let lastY: number | null = null;
  let acc = 0;
  let moved = false;
  const cellH = () => cellHeight(c.term) || 16;
  const start = (e: TouchEvent) => {
    if (e.touches.length !== 1) return;
    lastY = e.touches[0]!.clientY;
    acc = 0;
    moved = false;
    e.stopPropagation();
  };
  const move = (e: TouchEvent) => {
    if (lastY === null || e.touches.length !== 1) return;
    const t = e.touches[0]!;
    acc += t.clientY - lastY;
    lastY = t.clientY;
    if (Math.abs(acc) > 6) moved = true;
    const lines = Math.trunc(acc / cellH());
    if (lines) {
      acc -= lines * cellH();
      scrollAt(c, lines, t.clientX, t.clientY);
    }
    e.preventDefault();
    e.stopPropagation();
  };
  const end = (e: TouchEvent) => {
    if (lastY === null) return;
    lastY = null;
    if (moved) {
      e.preventDefault();
      e.stopPropagation();
    }
  };
  const opts = { capture: true, passive: false } as const;
  c.host.addEventListener('touchstart', start, opts);
  c.host.addEventListener('touchmove', move, opts);
  c.host.addEventListener('touchend', end, opts);
  // a mouse wheel (the browser dev mode, a mouse on the phone) and the swipe's steps: xterm reports them while tmux
  // asks for the mouse, otherwise copy-mode through the agent
  c.term.attachCustomWheelEventHandler((e) => {
    if (c.term.modes.mouseTrackingMode !== 'none') return true;
    if (e.deltaY) scrollBy(e.deltaY < 0 ? 3 : -3);
    return false;
  });
  return () => {
    c.host.removeEventListener('touchstart', start, opts);
    c.host.removeEventListener('touchmove', move, opts);
    c.host.removeEventListener('touchend', end, opts);
  };
}

/** keys typed into the terminal (direct mode) or sent by the key row; Ctrl from the key row applies once */
function input(data: string): void {
  const dir = wheelReport(data);
  if (dir && cur) return wheelStep(cur, data, dir);
  const t = useTerm.getState();
  if (t.ctrl && data.length === 1) {
    t.set({ ctrl: false });
    const c = ctrlChar(data);
    if (c) return write(c);
  }
  write(data);
}

export function pressKey(id: KeyId): void {
  const t = useTerm.getState();
  if (id === 'ctrl') return t.set({ ctrl: !t.ctrl });
  if (t.ctrl) t.set({ ctrl: false });
  write(keySeq(id, cur?.term.modes.applicationCursorKeysMode ?? false));
}

/** A typed character while Ctrl is armed: sent as a control key instead of going into the input field. */
export function ctrlFromField(ch: string): boolean {
  const t = useTerm.getState();
  if (!t.ctrl) return false;
  t.set({ ctrl: false });
  const c = ctrlChar(ch);
  if (c) write(c);
  return true;
}

/** The input field's text, sent whole and followed by Enter. */
export function sendText(text: string): void {
  if (!cur || !text) return;
  write(pasteSeq(text, cur.term.modes.bracketedPasteMode));
  write('\r');
}

/** A path on the VM after an upload, typed into the terminal (direct mode; otherwise it goes into the field). */
export function typePath(path: string): void {
  write(path + ' ');
}

/** keys as typed: the answer digits of a permission prompt select the option without Enter */
export function typeRaw(data: string): void {
  write(data);
}

export function setDirect(direct: boolean): void {
  useTerm.getState().set({ direct });
  const ta = cur?.term.textarea;
  if (!ta) return;
  // without inputmode=none a tap on the terminal would open the keyboard over the input field
  if (direct) {
    ta.removeAttribute('inputmode');
    cur?.term.focus();
  } else {
    ta.setAttribute('inputmode', 'none');
    ta.blur();
  }
}

function ack(n: number): void {
  if (!cur) return;
  const c = cur;
  c.ackBytes += n;
  if (c.ackBytes >= ACK_BATCH) {
    void invoke('term.ack', { tabId: c.tabId, bytes: c.ackBytes });
    c.ackBytes = 0;
  } else if (!c.ackTimer) {
    c.ackTimer = window.setTimeout(() => {
      c.ackTimer = null;
      if (c.ackBytes) void invoke('term.ack', { tabId: c.tabId, bytes: c.ackBytes });
      c.ackBytes = 0;
    }, 30);
  }
}

/** rows of the tmux status line to cut off, and whether it is at the top */
function hiddenStatus(): { lines: number; top: boolean } {
  return useData.getState().hello?.tmuxStatus ?? { lines: 1, top: false };
}

/** Fit to the host; the tmux status line gets extra rows that fall outside the host and are clipped exactly. */
function fit(): { cols: number; rows: number } {
  if (!cur) return { cols: 80, rows: 24 };
  const { term, host } = cur;
  try {
    if (host.clientWidth > 20 && host.clientHeight > 20) {
      const d = cur.fit.proposeDimensions();
      const hide = hiddenStatus();
      if (d && Number.isFinite(d.cols) && Number.isFinite(d.rows)) {
        const rows = d.rows + hide.lines;
        if (d.cols !== term.cols || rows !== term.rows) {
          term.resize(d.cols, rows);
          cur.resizedAt = Date.now();
          lift(cur);
        }
      }
      const cellH = cellHeight(term);
      const screen = term.element?.querySelector<HTMLElement>('.xterm-screen');
      if (screen) {
        const px = hide.lines * cellH;
        screen.style.clipPath = px ? (hide.top ? `inset(${px}px 0 0 0)` : `inset(0 0 ${px}px 0)`) : '';
        screen.style.marginTop = px && hide.top ? `${-px}px` : '';
      }
    }
  } catch {
    /* not laid out yet */
  }
  return { cols: Math.max(2, term.cols), rows: Math.max(2, term.rows) };
}

export async function openChannel(): Promise<void> {
  const c = cur;
  if (!c || c.opening) return;
  if (useConn.getState().state.kind !== 'online') return setState('offline');
  c.opening = true;
  setState('connecting');
  c.term.reset();
  const { cols, rows } = fit();
  try {
    const res = await Promise.race([
      invoke('term.open', { tabId: c.tabId, kind: 'tmux', session: c.session, cols, rows }),
      new Promise<{ ok: false; error: string }>((r) =>
        window.setTimeout(() => r({ ok: false, error: 'timeout' }), 10_000),
      ),
    ]);
    if (cur !== c) return;
    if (res.ok) {
      setState('live');
      void invoke('term.resize', { tabId: c.tabId, cols: c.term.cols, rows: c.term.rows });
    } else {
      if (res.error === 'timeout') void invoke('term.close', { tabId: c.tabId });
      setState('error', res.error === 'timeout' ? 'нет ответа за 10 с' : res.error);
    }
  } finally {
    c.opening = false;
  }
}

async function onExit(): Promise<void> {
  if (useConn.getState().state.kind !== 'online') return setState('offline');
  try {
    const { sessions } = await agent('list_active');
    setState(sessions.some((s) => s.name === cur?.session) ? 'detached' : 'ended');
  } catch {
    setState('offline');
  }
}

function openLink(uri: string): void {
  if (/^https?:\/\/(localhost|127\.0\.0\.1|0\.0\.0\.0)(:\d+)?(\/|$)/i.test(uri))
    return useApp.getState().toast(m.chat.noPorts);
  void invoke('launch.openExternal', { url: uri });
}

/** Attach a terminal for `session` to `host`; returns the cleanup that closes the channel (the session stays). */
export function mountTerminal(host: HTMLElement, session: string): () => void {
  const term = new Terminal({
    ...options(),
    allowProposedApi: true,
    scrollback: 1000,
    cursorBlink: false,
    drawBoldTextInBrightColors: false,
    minimumContrastRatio: 1,
  });
  const fitAddon = new FitAddon();
  term.loadAddon(fitAddon);
  const uni = new Unicode11Addon();
  term.loadAddon(uni);
  term.unicode.activeVersion = '11';
  term.loadAddon(new WebLinksAddon((_e, uri) => openLink(uri)));
  const c: Current = {
    tabId: `m${Math.random().toString(36).slice(2, 10)}`,
    session,
    term,
    fit: fitAddon,
    host,
    ackBytes: 0,
    ackTimer: null,
    opening: false,
    scrollPending: 0,
    scrolling: false,
    wheelUp: 0,
    wheelSeq: null,
    menuTimer: null,
    resizedAt: 0,
    blankRows: 0,
    dispose: [],
  };
  cur = c;
  useTerm.getState().set({ state: 'connecting', error: null, ctrl: false, menu: [], scrolled: false });
  term.open(host);
  setDirect(useTerm.getState().direct);
  term.onData((d) => input(d));
  term.onBinary((d) => input(d));
  term.onResize(({ cols, rows }) => {
    if (useTerm.getState().state === 'live') void invoke('term.resize', { tabId: c.tabId, cols, rows });
  });
  c.dispose.push(
    on('term.data', ({ tabId, data }) => {
      if (tabId !== c.tabId) return;
      const n = data.byteLength;
      term.write(data, () => {
        ack(n);
        readScreen(c);
      });
    }),
    on('term.exit', ({ tabId }) => {
      if (tabId === c.tabId && cur === c) void onExit();
    }),
  );
  let timer = 0;
  const ro = new ResizeObserver(() => {
    window.clearTimeout(timer);
    timer = window.setTimeout(fit, 80);
  });
  ro.observe(host);
  c.dispose.push(() => ro.disconnect(), wireGestures(c));
  // offline -> overlay; back online and the first session list arrived -> attach again
  c.dispose.push(
    useConn.subscribe((s, p) => {
      if (p.state.kind === 'online' && s.state.kind !== 'online') setState('offline');
    }),
    useData.subscribe((d, p) => {
      if (d.sessionsSynced && !p.sessionsSynced && useTerm.getState().state === 'offline') void openChannel();
      if (JSON.stringify(d.hello?.tmuxStatus) !== JSON.stringify(p.hello?.tmuxStatus)) fit();
    }),
    useApp.subscribe((s, p) => {
      if (s.dark !== p.dark) term.options.theme = terminalTheme(s.dark);
      if (s.settings?.appearance.fontSize !== p.settings?.appearance.fontSize) {
        term.options.fontSize = options().fontSize;
        fit();
      }
    }),
  );
  void loadTermFont().then(() => {
    if (cur !== c) return;
    fit();
    void openChannel();
  });
  return () => {
    window.clearTimeout(timer);
    for (const d of c.dispose) d();
    if (c.ackTimer) window.clearTimeout(c.ackTimer);
    if (c.menuTimer) window.clearTimeout(c.menuTimer);
    // leaving the chat scrolled up: the PC shows the same pane, it must not stay scrolled (or in copy-mode)
    if (useTerm.getState().scrolled) void leaveHistory(c);
    void enqueue(() => invoke('term.close', { tabId: c.tabId }));
    term.dispose();
    host.style.transform = '';
    if (cur === c) cur = null;
  };
}
