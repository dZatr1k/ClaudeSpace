# Changelog

## 0.7.26
Agent:
- Usage in dollars no longer counts new models as free. ccusage ran with `--offline`, on the price list built into it,
  which has no Opus 5.6. Now it downloads the current list, and without a network uses the built-in one as before.
  The kept days are read once more with the new prices, and a day with a model that had no price is tried again every
  6 hours.

## 0.7.25
App:
- «Расход» opens at once with the last numbers and refreshes them. The charts do not wait for the 5-hour window, and
  a failed refresh says why instead of leaving old numbers without a word.

Agent:
- Usage of the days before yesterday is read once and kept (`usage-days.json`), so a refresh reads only the
  transcripts written since yesterday: 7 days take 1.4 s on 3.5 GB of transcripts. A new ccusage version, with its
  prices, reads the days again. The days follow a project that was renamed or moved.
- The current 5-hour window is read in full once, then only from the transcripts written since it began. `ccusage
  blocks` always reads everything: up to a minute on a busy VM, longer than the agent waited.
- The charts count Claude Code only (`ccusage claude daily`), without other agents ccusage knows. A project's usage
  goes by its transcript folder.

## 0.7.24
App:
- The VM no longer runs ccusage every five minutes when nothing shows its answer, that is with real subscription
  limits in the status bar or with several accounts. A run read every transcript on the VM (gigabytes).
- The «думает» icon turns in steps from one timer. As a CSS animation it made the window draw every frame of the
  monitor for as long as any chat was working.
- A new status, «работает в фоне»: Claude has finished its turn, and a background command it started still runs. Such
  sessions used to show the raw word «shell», and /compact, /clear and /model were refused as if Claude were busy.
  They stand right after the working ones in the list.
- A session tab that could not open is tried again after a reconnect, without pressing «Повторить». A connection lost
  while a tab was opening no longer leaves it with an error.
- Quitting within half a second of a tab change keeps that change.
- main.log keeps only the handshake, the login and failures of SSH. The rest was 97 % of the log.

Agent:
- Quick actions (/compact, /clear, /model) work while only a background command runs.
- A project with several running chats shows the status of the most important one (waiting, working, background,
  idle) and opens that session. It used to be whichever chat came last.

## 0.7.23
App:
- Images and files upload again when nine or more tabs are open, and a tenth tab opens. sshd allows ten sessions per
  connection (`MaxSessions`); every tab takes one, and so do the agent and file transfer. Past the limit the app showed
  «Channel open failure: open failed». Now it opens another SSH connection when the server refuses a session.

## 0.7.22
App:
- Tabs have a row of their own under the title bar, as wide as the window (BACKLOG 27). In the title bar they shared
  the space with the buttons: at 1440 px four of twelve fitted and the next one was cut off by the search button.
  Tabs narrow when there are many, then the row scrolls and its edge fades where it goes on.
- The active tab is always in view: after Ctrl+Tab, Ctrl+digit, a new tab, a pick in the sidebar or a resize.
- «+» and «▾» stay next to the tabs and no longer scroll away. «▾» shows how many tabs did not fit and whether one of
  them waits for an answer; its menu lists every tab with its state, under the same name as on the tab.
- Chats of one project had identical tabs. Now such a tab also shows the chat's title («Alpha · Починка сборки»), or
  the session name while there is no title.

## 0.7.21
Agent:
- Doctor no longer reports «формат изменился: не читается: текст запросов» when most of the recent chats were driven
  by slash commands (`/skill`, custom commands): a command sent to Claude now counts as a readable request. A verdict
  saved by an older agent is checked again after the update, so a false alarm goes away by itself.
- The chat list shows every chat that has a reply from Claude. One without a title or a typed prompt used to be hidden.

## 0.7.20
App:
- «Аккаунты»: the warning sign stands on the line of the limit that is running out, in its own column, so the
  meters line up in every row. It used to sit between the two lines and push them right.

## 0.7.19
App:
- «Система → Аккаунты» shows each account's limits with the same meters as the status bar, one line per limit
  with its reset time («сброс в 06:38», «сброс пн 21 дек. в 06:53»). The meter is a shared component now.

## 0.7.18
App:
- UI usage stats on this PC (BACKLOG 26, stage 1): how many times a day each button, menu item, list row, palette
  pick and command (palette, hotkey) is used and which screens and panels get opened. Counters go to
  `ui-stats.json` in the app's data folder once a minute and on quit, with the day each id first appeared in this
  installation. Only ids and counts: no project names, paths or text, and nothing is sent anywhere. «О программе →
  Статистика нажатий» turns it off and «Удалить собранное» removes the file. On by default; dev runs do not count.
- Every control carries a fixed `data-ui` id (`area.element`); menu items need a `uiId`. A test fails on a control
  without an id, a repeated id or one built from a template, and the build reads the ids into a catalog.

## 0.7.17
App:
- A project can be renamed or moved to another folder on the VM: «Переименовать или перенести…» in the project's
  context menu (and in the palette's project actions). The dialog shows the full path with the folder name selected;
  the button reads «Переименовать» when the parent folder stays and «Перенести» otherwise. While a tmux session or
  another process works inside the folder, the dialog lists them and the button stays off until they end.
- Groups in the project list: «Новая группа…» under «＋» next to the filter, in the palette and in a project's menu.
  A project goes into a group from its menu («В группу «…»», «Убрать из группы «…»») or by dragging its row onto
  the group or onto «Без группы». Groups sit on top by name and collapse; a filter opens the ones with matches.
  Groups only gather rows: no folder moves on disk. They are kept on the VM, so every app there shows the same.
- A dialog opened from a menu now keeps the focus in its field: the menu no longer takes it back when it closes, and
  a dialog can name the field to focus instead of the × button.

Agent:
- `project_busy {path}` and `project_move {from, to}`. The move renames the folder and takes along what Claude Code
  keeps by its path: the chats (archived ones too) with their memory and subagent logs, the `cwd` inside every
  transcript, trust and per-project settings in `.claude.json` of every account, `githubRepoPaths`, and git worktree
  links (`git worktree repair`). Only inside the home folder, never into an existing path, refused while anything
  runs there.
- `group_create`, `group_edit`, `group_delete`, `project_group`: groups in the project list, kept in
  `~/.local/state/claudespace/project-groups.json`. Every project in `projects_changed` has a `group`, and the event
  carries the list of groups. A moved project keeps its group.
- A home folder under `/tmp` (the tests' fake one) no longer hides chat folders from the project list.

## 0.7.16
App:
- A new chat from a project can start on any Claude Code account, not only the current one. The project's panel
  on the right has an «Аккаунт» row above «Новый чат» (the current account is picked until you choose another),
  and the project's context menu lists «Новый чат на «…»» for every signed-in account.

## 0.7.15
App:
- The status bar shows the subscription limits as two small meters, «5 ч ▬▭▭ 10%» and «неделя ▬▭▭ 15%», instead of
  plain text. A meter turns yellow from 75 % and red from 90 %; the tooltip still lists every limit.
- With more than one Claude Code account, the current one now sits right after the VM's name in the status bar,
  before the resources.
- Every Claude Code account has a badge: one or two characters in a color of its own (the first letter of the name
  and a free color by default). «Аккаунты» → ⋯ → «Изменить…» sets the name, the characters and the color. The badge
  shows next to the current account in the status bar, in the account menu and the new-chat dialog, on every session
  of the account in the sidebar, on its tab and in the bar under the terminal, so it is clear which account a chat
  spends.

Agent:
- `account_edit {account, name, color, mark?}` replaces `account_rename`; `accounts` returns each account's `color`
  and `mark`. A new account gets a color no other account has and keeps it.
- A session's `account` now comes from the Claude process itself: the agent reads only `CLAUDE_CONFIG_DIR` from
  `/proc/<pid>/environ`. A chat started by hand with `CLAUDE_CONFIG_DIR=~/.claude-accounts/<id> claude` shows its
  account's badge, and that account cannot be removed while the chat runs.

## 0.7.14
App:
- Signing in to a Claude Code account can now happen in the VM's desktop (RDP): «Открыть на VM (RDP)» opens the
  sign-in in a private window of the desktop's default browser (Firefox, Chromium, Chrome, Brave, Edge; others in a
  normal window). After «Authorize» the login finishes by itself: the page hands the code straight to Claude Code on
  the VM, nothing to copy. The dialog remembers the choice for the next sign-in.
- The sign-in dialog of a Claude Code account says where the six-digit code from claude.ai's e-mail goes: into the
  sign-in window, not into the dialog's code field (which takes the long code shown after Authorize).

Agent:
- New methods `account_login_open` and `account_login_wait`. `claude auth login` now runs with `BROWSER` set to
  `loginurl.py`, which only writes down the link Claude Code wanted to open; the agent opens that link, and no other,
  when asked.

Release:
- A new version is published only when its update files are uploaded. Until now the release went public a minute or
  two before `latest.yml`, and an update check in that window said «релизы не найдены (404)». The release workflow
  now uploads the installer and the AppImage to a draft and publishes it at the end; a failed AppImage build does
  not hold back the Windows update.

## 0.7.13
App:
- Real subscription limits, the same numbers as `/usage` in Claude Code. «Расход» opens with a «Лимиты подписки»
  section: the plan, and a tile per limit (the 5-hour window, the week, and per-model weekly limits where the plan
  has them) with the percent used and when it resets. A bar turns yellow from 75 % and red from 90 %, with a warning
  sign next to the percent. The status bar shows «5 ч: 7% · неделя: 1%» instead of ccusage's token count, and lists
  every limit in its tooltip.
- The «До сброса» tile of the current window now shows the real reset time. ccusage starts its blocks on the hour and
  ends them 5 hours later, which can be hours away from the actual reset (BACKLOG 17). Without the limits it says the
  time is approximate.
- When the limits cannot be read (Claude Code is not logged in, its token expired, no network), the section says why
  and what to do, and keeps the last numbers with their time. A limit whose reset time has passed shows 0 %.

- Several Claude Code accounts (BACKLOG 23). «Система → Аккаунты» lists them with the e-mail, the plan, the limits
  and whether the login still works. «Добавить аккаунт» signs in without a terminal: the app runs
  `claude auth login` on the VM, opens claude.ai in its own window with an empty browser profile and passes the code
  from the page back to Claude Code. The code can also be pasted by hand after signing in in a normal browser. The
  new account shares chats, instructions, settings, hooks and skills with the main one (links to `~/.claude`) and
  gets the main account's MCP servers and trusted folders. New chats start on the current account; the status bar
  switches it in two clicks, the new chat dialog lets you pick another one, and a session on a second account shows
  its name in the list.
- Limits of every account, refreshed one after another every 2 minutes. The status bar shows the current account's
  limits; with several accounts it no longer falls back to ccusage's token count, which mixes all accounts.

Agent:
- New methods `accounts`, `account_create`, `account_login`, `account_login_code`, `account_login_cancel`,
  `account_current`, `account_rename`, `account_remove`; `new_session` and `limits` take `account`. The agent still
  never opens a `.credentials*` file: signing in is done by `claude auth login`, the agent only writes the code to
  its input.
- New method `limits`. The agent itself still never opens Claude Code's credentials: it runs `limits.py`, a separate
  script, which reads the access token, sends it only to `api.anthropic.com/api/oauth/usage` and prints only the
  limits. The script never prints, stores or refreshes the token; an expired token is not sent at all. The answer is
  cached for a minute in `~/.cache/claudespace/limits.json`, shared by the PC and the phone.

## 0.7.12
Phone (Android app, not released yet):
- A swipe now scrolls the chat when Claude Code runs in its fullscreen mode (`"tui": "fullscreen"`). That mode draws
  on the alternate screen and keeps no tmux history, so the swipe used to scroll an empty copy-mode. When tmux has
  `mouse on`, the swipe now sends wheel steps through xterm, the same as a mouse wheel on the PC: tmux passes them to
  an app that takes the mouse or scrolls its own history. «Вниз» and typing send the same number of steps back
  down. Without `mouse on` the swipe uses tmux copy-mode as before.
- No more empty strips above the header and below the input field (and above the keyboard) on Android 14 and older.
  The window now draws under the system bars, as on Android 15. Before, both Android and the page kept clear of the
  bars, so the space was doubled. The connection log notes the Android and WebView versions and the bar sizes.
- The answer buttons no longer flicker. They took rows from the terminal, so tmux resized the window, Claude Code
  cleared the screen to draw it again, and a menu read in between found nothing: the buttons went away, the terminal
  grew back, and the loop went on. Now the buttons cover the bottom of the terminal and tmux keeps its size; the
  terminal moves up only as far as needed to keep its text above them (blank rows at the bottom go first). A resize
  from the keyboard or a turn of the phone no longer hides the buttons while Claude Code redraws.

App:
- No more "A JavaScript error occurred in the main process: Connection lost before handshake" dialog. When the
  connection dropped before the SSH handshake (a ready timeout or a reset socket, as on reconnect over a bad link or
  after the PC wakes up), ssh2 reported a second error as the socket closed, and nothing listened for it. The app now
  takes the first error, closes the client and ignores the rest.
- The PC tunnel no longer stays «busy» for minutes after a reconnect. When the PC changes network or wakes up, the app
  reconnects at once, but sshd on the VM keeps the old connection, and with it port 2222, until its own timeouts fire
  (16 minutes in one case; `win` and «Диск ПК» were down all that time). The agent now records which sshd session holds
  the tunnel, and a later connection of the same installation closes that session when the port does not answer.
  Sessions of other installations, and holders the agent has no record of, are left alone.

Agent:
- A prompt that is only pasted text no longer goes missing. Claude Code now wraps a paste in `<pasted_content>`
  tags, and the agent took any prompt that starts with `<` for a command echo. Such chats had no prompt in the list,
  the phone history, search or the last-prompt line. With one of them among the two latest chats, the status bar
  said the Claude Code format had changed ("не читается: текст запросов").
  The chat index is rebuilt once after the update, so older chats get their prompt too.
- The compatibility check now calls a field unreadable only when most of the checked chats miss it. Out of the two
  latest chats, one without a typed prompt (a chat started with `/clear`, say) used to be enough for the warning.

## 0.7.11
- Several ClaudeSpace apps on one VM (the PC and, later, the phone): a sudo password prompt or a link from a chat now
  goes to the app whose terminal it came from. Before, the app that connected last got all of them. The terminal the
  user last typed or clicked in decides; a request from a terminal of no app (`cc` over SSH) is left to the VM, as
  without ClaudeSpace.
- The app no longer replaces an agent of a newer ClaudeSpace release on the VM with its own older one, so two apps
  that update at different times do not undo each other's update. If the newer agent speaks another protocol, the
  app asks to be updated.
- A link clicked right after the app connects is no longer lost: the agent listens for links before it sends the
  first lists.

Performance (findings and measurements in `docs/PERF.md`):
- Background terminal tabs are no longer drawn. They were hidden with `visibility: hidden`, which xterm does not
  count as off screen, so each one redrew as often as the visible tab and kept the GPU process busy. Now they sit
  outside the window, and xterm pauses them. The WebGL canvas keeps its drawing buffer only until the one-off glyph
  size check has run.
- The agent runs git far less often. `git status` created `.git/index.lock`, which changed the mtime of `.git`, and
  the git cache used that mtime as its key: every poll ran git again, up to 128 times a minute while Claude worked.
  Now git runs with `--no-optional-locks`, the cached summary expires after 8 s for a folder with a session and
  after a minute for the rest, and the project where Claude is busy is checked every 10 s. A chat that only grows
  no longer rebuilds the project list.
- ccusage reads every transcript on the VM on each run. It now runs under `nice` and `ionice`, the status bar does
  not refresh usage while the window is hidden, and a reconnect takes the agent's result if it is under 5 minutes
  old.
- The chat index (`~/.cache/claudespace/chats.json`) is written at most every 45 s and when the agent exits, not
  after every change of a running chat.
- The agent is no longer reinstalled at every connection after a release. The release is built on Windows, where
  the checkout gave the agent CRLF line endings, so its hash differed from Linux builds of the same version.
  `.gitattributes` keeps `agent/` in LF. The install uploads up to 6 files at a time instead of one by one.
- Smaller polls: one tmux call instead of two, the `claude-tmux` service state cached for a minute, mosh servers
  found in `/proc` instead of `ps`, and rows of `/proc/net/tcp` that are not listening skipped before decoding.
- The «Сведения» panel of a session reloads at most every 15 s while Claude writes, not on every new line of the
  transcript.
- The notification sound's audio context is suspended 1.5 s after the sound ends.
- Terminal output after a quiet spell, such as the echo of a key, goes to the window at once instead of after 8 ms;
  bursts are still batched. The window acknowledges output every 128 KB or 250 ms instead of 64 KB or 30 ms.

## 0.7.10
- A link clicked in a Claude Code chat opens in the PC's browser, and Claude Code no longer says «Couldn't open your
  browser». Chats started by ClaudeSpace get `BROWSER` set to the agent's `openurl.py`; the script hands the link to
  the app through the agent, and the app opens it like a click in the terminal (`localhost` through a port forward).
  A click that reaches both the terminal and Claude Code opens one tab. Chats that were already running get this
  after a restart. Without the app, the script falls back to `xdg-open` on the VM desktop.

## 0.7.9
- Attach any file to a chat, not only pictures: PDF, Markdown, text, code, archives. Drop files on the terminal, or
  pick them with «Прикрепить» on the Claude bar, Ctrl+Shift+A, the palette or the terminal's right-click menu.
  The file is uploaded to the VM (`~/.cache/claudespace/files/<hash>/<name>`, kept for a week) and its path is typed
  into the prompt; Claude reads it from there. Pictures still go to `images/`, so Claude Code attaches them as before.
  Up to 100 MB per file. The name keeps letters of any script, digits, `.`, `_` and `-`; anything else becomes `_`,
  so the path can be pasted without quotes.

## 0.7.8
- New port toast: no more toasts for ports the system picked at random (test runners such as vitest, helper
  servers); they still show in the Ports tab. A port is offered only after it has been listening for 5 seconds,
  and the same port of a project at most once in 30 minutes, so a dev server restarting on save does not repeat it.
- Create project: a folder made outside `~/projects` (for example `~/name`) now shows in the project list right away.
  Before, it stayed hidden until a chat was started in it. The agent keeps such folders in
  `~/.local/state/claudespace/created-projects.json` and drops them once they are deleted.
- Create project: when the path is outside the home folder, the error names the real home path and suggests
  `<home>/projects/<name>`. The app labels the home folder «home», so `/home/<name>` looked like the right place.

## 0.7.7
- Claude settings → Plugins: a click on a plugin's skill opens it in Skills, selected, with its group opened.

## 0.7.6
- Markdown (file viewer, skills on the Claude screen, chat preview): tables, strikethrough, task lists, bare links
  and footnotes are rendered instead of shown as raw text with pipes. A table wider than the view scrolls inside
  its own box.
- The YAML header of skills and memory notes is shown as a yaml block. Before, its `---` lines turned into a rule
  and a heading with all fields run together.

## 0.7.5
- Claude settings: every list is split into collapsible groups by whose it is (all projects, a project, a plugin);
  memory notes are grouped by project, CLAUDE.md files by folder. Other projects' notes start collapsed. Groups
  you open or close stay that way while the app runs.
- Claude settings → Plugins: each plugin lists the skills and hooks it brings.

## 0.7.4
- Settings: every setting explains itself in a hint that shows when the pointer rests on its name (or the «?»
  next to it), or on keyboard focus. States and warnings stay visible. Rewritten hints, shorter labels, fixed
  layouts of the Connection and PC ↔ VM tabs, an outdated note about Claude Code colours removed.
- Notification sound: a «Обзор…» button to pick the file, «По умолчанию» to clear it; %USERPROFILE% in the path
  now works.
- Usage chart: axis labels fit (300M instead of a clipped 300.0M), and switching periods quickly no longer leaves
  the chart of the previous period on screen.
- Images: the same picture pasted twice is uploaded to the VM once (files are named by content).

## 0.7.3
- The tmux status line (session name, clock, host) is hidden in the app's terminals: tmux gets one more row than
  the window shows and that row is cut off, so SSH and phone clients keep their status line. Settings →
  Terminal → «Прятать строку tmux» turns it back on.
- Split view: each pane has a thin header with the project name, the chat title and its state.

## 0.7.2
- WebGL terminal renderer draws glyphs at full size. The cause of the small letters: Electron's canvas rejects a
  font value that starts with a space and falls back to 10px, and xterm builds its glyph font that way. The app
  now trims the value. The self-check measures glyph height on the real terminal too and still switches to DOM
  if something goes wrong.

## 0.7.1
- Claude bar: text you had started typing no longer gets the command appended to it. The app puts the draft
  aside with Claude Code's own stash (Ctrl+S), and Claude Code brings it back once the command has run.
- Syntax highlighting in the file viewer for common languages (TypeScript, Python, C#, shell, JSON, YAML and
  more), also in fenced code blocks of markdown documents.
- Git tab: a commit opens with its message, changed files and patch.
- The Claude settings and usage screens have labelled buttons in the title bar («Настройки Claude», «Расход»).

## 0.7.0
- Several chats on screen: the layout button in the title bar shows one tab, two side by side, two stacked or
  four. Clicking a tab puts it into the focused pane; Ctrl+Alt+← / → moves between panes. The layout is restored
  on the next start.
- Usage (System → Расход): the current 5-hour window as tiles (tokens, time to reset, pace, projection) and
  charts for 7, 14 or 30 days by day, project and model.
- WebGL terminal renderer checks itself: if glyphs come out much narrower than they should (a GPU issue seen on
  Windows), the terminal switches to the DOM renderer and says so.

## 0.6.1
- Same features as 0.6.0, which was not published: its build stopped on a failing test.
- Removing a task checks every tmux pane for work inside its folder, not only the active one.

## 0.6.0
- Files tab: the folder of the current chat, project or session as a tree with git marks; a viewer for text,
  markdown and images; paste a path into the chat, download to the PC, open in VS Code; drop files from the PC
  onto a folder to upload them.
- Git tab: branch and upstream, changed files by group, recent commits, a diff viewer; changes are made in lazygit.
- Claude bar under the terminal: the chat's status, Interrupt (Esc), Compact (/compact), Clear (/clear, asks
  first) and a model menu (/model). Commands are typed into the pane where that Claude runs and only while it is
  idle, so a click never answers a permission prompt. The same actions are in the Ctrl+K palette.
- Claude settings screen (the Claude button in the title bar): edit CLAUDE.md files and memory notes, see MCP
  servers, skills, plugins and hooks. MCP keys and full server commands stay on the VM. A save never overwrites
  a file that changed on the VM while you were editing it.
- Tasks in separate folders: Git tab → New task creates a branch in its own git worktree
  (`.claude/worktrees/<name>` inside the repo) and opens a new chat there, so a second Claude works without
  touching the main checkout. The Git tab lists the tasks with their changes and removes finished ones (only
  clean ones, or after a warning; the branch is deleted only if it is merged).
- Two ClaudeSpace copies on one VM (say, a dev build and the installed app) no longer unmount each other's PC disk
  on exit.

## 0.5.0
- Images in chats: paste a screenshot with Ctrl+V or drop image files onto a terminal. The image is uploaded
  to the VM (`~/.cache/claudespace/images`, kept for a week) and its path is pasted, so Claude Code attaches it.
- The empty space after the tabs moves the window.

## 0.4.0
- Startup splash: the app shows the connection stages (settings, login, agent) while it connects to the VM
  instead of an empty window saying "no connection"; retry or open offline if the VM does not answer.

## 0.3.0
- UI redesign: warm graphite palette with an orange accent, new start screen, unified connection and
  terminal state cards, clearer copy, better contrast in both themes (ANSI colors included).

## 0.2.3
- First release delivered by auto-update; changelog added.

## 0.2.2
- Fix auto-update: the packaged app could not load electron-updater, so checks never ran.
- Each tag now produces a single GitHub release.

## 0.2.1
- Much quieter SSH debug log (no per-packet lines); updater status changes are logged.

## 0.2.0
- First public release: Windows installer, auto-update from GitHub Releases, tray, autostart,
  in-app sudo password prompt, chat full-text search, PC link (reverse tunnel + PC disk), port forwarding.
