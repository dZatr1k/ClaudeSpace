import { CheckCircle2, Info, LoaderCircle, Plus, TriangleAlert, X } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import * as A from '../../actions';
import type { BusyItem } from '@shared/protocol';
import { AgentCallError, agent } from '../../bridge';
import { t } from '../../i18n/ru';
import { matches, shortPath } from '../../lib/format';
import { useData } from '../../stores/data';
import type { Dialog, Toast } from '../../stores/ui';
import { useUi } from '../../stores/ui';
import { branchFromName } from '../../lib/branch';
import { createTask } from '../../lib/worktrees';
import { Button } from '../ui/Button';
import { Modal } from '../ui/Modal';
import { AccountLoginDialog, AddAccountDialog, EditAccountDialog } from './Accounts';
import { AccountChoice } from '../ui/AccountChoice';
import { currentAccount } from '../../stores/data';

const close = () => useUi.getState().set({ dialog: null });
const inputCls =
  'h-8 w-full rounded-[4px] border border-control bg-base px-2.5 text-[13px] outline-none focus:border-accent focus:outline focus:outline-1 focus:outline-accent';

function Confirm({ d }: { d: Extract<Dialog, { kind: 'confirm' }> }) {
  return (
    <Modal
      open
      onClose={close}
      title={d.title}
      width={460}
      footer={
        <>
          <Button data-ui="dialog.confirm.cancel" onClick={close}>
            {t.actions.cancel}
          </Button>
          <Button
            data-ui="dialog.confirm.ok"
            variant="danger"
            autoFocus
            onClick={() => {
              close();
              d.onConfirm();
            }}
          >
            {d.confirm}
          </Button>
        </>
      }
    >
      {d.danger && (
        <div className="mb-2 flex items-center gap-2 font-semibold text-st-error">
          <TriangleAlert size={15} aria-hidden />
          {d.danger}
        </div>
      )}
      {d.body && <div className="text-[13px] leading-relaxed text-muted">{d.body}</div>}
    </Modal>
  );
}

function Prompt({ d }: { d: Extract<Dialog, { kind: 'prompt' }> }) {
  const [v, setV] = useState(d.value);
  const submit = () => {
    close();
    d.onSubmit(v);
  };
  return (
    <Modal
      open
      onClose={close}
      title={d.title}
      width={460}
      footer={
        <>
          <Button data-ui="dialog.prompt.cancel" onClick={close}>
            {t.actions.cancel}
          </Button>
          <Button data-ui="dialog.prompt.ok" variant="primary" onClick={submit}>
            {d.confirm}
          </Button>
        </>
      }
    >
      <input
        autoFocus
        className={inputCls}
        value={v}
        placeholder={d.placeholder}
        aria-label={typeof d.title === 'string' ? d.title : undefined}
        onChange={(e) => setV(e.target.value)}
        onKeyDown={(e) => e.key === 'Enter' && submit()}
      />
      {d.hint && <div className="mt-1.5 text-[12px] text-faint">{d.hint}</div>}
    </Modal>
  );
}

function NewChat() {
  const home = useData((d) => d.hello?.home ?? null);
  const [account, setAccount] = useState(() => currentAccount(useData.getState()));
  const [dirs, setDirs] = useState<string[] | null>(null);
  const [q, setQ] = useState('');
  const [other, setOther] = useState<string | null>(null);
  const [missing, setMissing] = useState<string | null>(null);
  const [idx, setIdx] = useState(0);
  useEffect(() => {
    agent('list_dirs').then(
      (r) => setDirs(r.dirs),
      () => setDirs(useData.getState().projects.map((p) => p.path)),
    );
  }, []);
  const list = useMemo(() => (dirs ?? []).filter((d) => matches(q, shortPath(d, home), d)), [dirs, q, home]);
  const pick = (d: string) => {
    close();
    void A.newChat(d, account);
  };
  const submitOther = async () => {
    if (!other) return;
    const path = other.startsWith('~/') && home ? home + other.slice(1) : other;
    try {
      await agent('project_preview', { path });
      pick(path);
    } catch {
      setMissing(path);
    }
  };
  return (
    <Modal open onClose={close} title={t.dialogs.newChatTitle} width={520}>
      <AccountChoice value={account} onChange={setAccount} className="mb-2" />
      {other === null ? (
        <>
          <input
            autoFocus
            className={inputCls}
            placeholder={t.sidebar.filter}
            aria-label={t.sidebar.filter}
            value={q}
            onChange={(e) => {
              setQ(e.target.value);
              setIdx(0);
            }}
            onKeyDown={(e) => {
              if (e.key === 'ArrowDown') setIdx((i) => Math.min(list.length, i + 1));
              if (e.key === 'ArrowUp') setIdx((i) => Math.max(0, i - 1));
              if (e.key === 'Enter') {
                if (idx < list.length) pick(list[idx] as string);
                else setOther((home ?? '~') + '/projects/');
              }
            }}
          />
          <div className="mt-2 max-h-[46vh] overflow-y-auto">
            {dirs === null && (
              <div className="flex items-center gap-2 p-2 text-[12px] text-muted" role="status">
                <LoaderCircle size={12} className="anim-spin" aria-hidden />
                {t.dialogs.loadingDirs}
              </div>
            )}
            {list.map((d, i) => (
              <button
                data-ui="dialog.newChat.folder"
                key={d}
                className={`mono flex h-8 w-full items-center rounded-[4px] px-2 text-left text-[12px] ${i === idx ? 'bg-selected text-fg' : 'hover:bg-hover'}`}
                onMouseEnter={() => setIdx(i)}
                onClick={() => pick(d)}
              >
                {shortPath(d, home)}
              </button>
            ))}
            <button
              data-ui="dialog.newChat.otherFolder"
              className={`flex h-8 w-full items-center gap-2 rounded-[4px] px-2 text-left text-[13px] font-medium text-accent-text ${idx === list.length ? 'bg-selected' : 'hover:bg-hover'}`}
              onClick={() => setOther((home ?? '~') + '/projects/')}
            >
              <Plus size={14} aria-hidden />
              {t.dialogs.otherFolder}
            </button>
          </div>
        </>
      ) : (
        <div className="space-y-2">
          <label htmlFor="cs-other-path" className="block text-[12px] text-muted">
            {t.dialogs.path}
          </label>
          <input
            id="cs-other-path"
            autoFocus
            className={`${inputCls} font-mono text-[12px]`}
            value={other}
            onChange={(e) => setOther(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && void submitOther()}
          />
          {missing && (
            <div className="flex items-center gap-2 text-[13px]">
              <span>{t.dialogs.folderMissing(shortPath(missing, home))}</span>
              <Button
                data-ui="dialog.newChat.createMissing"
                small
                variant="primary"
                onClick={async () => {
                  const p = await A.createProject(missing, false);
                  if (p) pick(p.path);
                }}
              >
                {t.actions.create}
              </Button>
            </div>
          )}
          <div className="flex justify-end gap-2 pt-2">
            <Button data-ui="dialog.newChat.otherCancel" onClick={() => setOther(null)}>
              {t.actions.cancel}
            </Button>
            <Button data-ui="dialog.newChat.otherStart" variant="primary" onClick={() => void submitOther()}>
              {t.actions.newChat}
            </Button>
          </div>
        </div>
      )}
    </Modal>
  );
}

function CreateProject() {
  const home = useData((d) => d.hello?.home ?? '~');
  const [path, setPath] = useState(`${home}/projects/`);
  const [git, setGit] = useState(true);
  const submit = async () => {
    const p = await A.createProject(path, git);
    if (p) {
      close();
      useUi.getState().setSelection({ kind: 'project', path: p.path });
    }
  };
  return (
    <Modal
      open
      onClose={close}
      title={t.dialogs.createProject}
      footer={
        <>
          <Button data-ui="dialog.createProject.cancel" onClick={close}>
            {t.actions.cancel}
          </Button>
          <Button data-ui="dialog.createProject.create" variant="primary" onClick={() => void submit()}>
            {t.actions.create}
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        <label htmlFor="cs-project-path" className="block text-[12px] text-muted">
          {t.dialogs.projectPath}
        </label>
        <input
          id="cs-project-path"
          autoFocus
          className={`${inputCls} font-mono text-[12px]`}
          value={path}
          onChange={(e) => setPath(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && void submit()}
        />
        <label className="flex items-center gap-2 text-[13px]">
          <input
            data-ui="dialog.createProject.gitInit"
            type="checkbox"
            checked={git}
            onChange={(e) => setGit(e.target.checked)}
            className="accent-[var(--accent)]"
          />
          {t.dialogs.gitInit}
        </label>
      </div>
    </Modal>
  );
}

/** "~/x" and "x/" as the agent will read them; only to tell a rename (same parent) from a move */
function normalizeTarget(v: string, home: string | null): string {
  let s = v.trim();
  if (s.length > 1) s = s.replace(/\/+$/, '');
  if (home && (s === '~' || s.startsWith('~/'))) s = home + s.slice(1);
  return s;
}

function parentOf(p: string): string {
  return p.slice(0, Math.max(p.lastIndexOf('/'), 0));
}

/** Rename / move a project folder with its chats (BACKLOG 22). Polls what runs inside: the move is refused while a
 * tmux session or another process works in the folder, so the button waits until they are closed. */
function MoveProject({ from }: { from: string }) {
  const home = useData((d) => d.hello?.home ?? null);
  const [to, setTo] = useState(from);
  const [busy, setBusy] = useState<BusyItem[] | null>(null);
  const [checkErr, setCheckErr] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [running, setRunning] = useState(false);
  useEffect(() => {
    let alive = true;
    const check = () =>
      agent('project_busy', { path: from })
        .then((r) => {
          if (!alive) return;
          setBusy(r.busy);
          setCheckErr(null);
        })
        .catch((e: Error) => alive && setCheckErr(e.message));
    void check();
    const id = setInterval(() => void check(), 2000);
    return () => {
      alive = false;
      clearInterval(id);
    };
  }, [from]);
  const target = normalizeTarget(to, home);
  const changed = target !== '' && target !== from;
  const rename = changed && parentOf(target) === parentOf(from);
  const can = changed && busy !== null && busy.length === 0 && !checkErr && !running;
  const submit = async () => {
    if (!can) return;
    setRunning(true);
    setErr(null);
    const r = await A.moveProject(from, to.trim());
    setRunning(false);
    if (r.ok) {
      close();
      return;
    }
    if (r.error instanceof AgentCallError && r.error.code === 'busy')
      setBusy((r.error.payload.data as { busy?: BusyItem[] } | undefined)?.busy ?? []);
    else setErr(r.error.message);
  };
  return (
    <Modal
      open
      onClose={running ? () => undefined : close}
      title={t.dialogs.moveTitle}
      width={560}
      footer={
        <>
          <Button data-ui="dialog.moveProject.cancel" onClick={close} disabled={running}>
            {t.actions.cancel}
          </Button>
          <Button
            data-ui="dialog.moveProject.move"
            variant="primary"
            disabled={!can}
            onClick={() => void submit()}
          >
            {running ? t.dialogs.moveRunning : rename ? t.dialogs.moveRename : t.dialogs.moveMove}
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        <p className="text-[12px] leading-relaxed text-muted">{t.dialogs.moveHint}</p>
        <label htmlFor="cs-move-path" className="block text-[12px] text-muted">
          {t.dialogs.movePath}
        </label>
        <input
          id="cs-move-path"
          data-autofocus
          spellCheck={false}
          className={`${inputCls} font-mono text-[12px]`}
          value={to}
          disabled={running}
          aria-invalid={err ? true : undefined}
          aria-describedby={err ? 'cs-move-error' : undefined}
          onFocus={(e) => {
            // the name is what people change most: select it while the path is untouched (on the next frame:
            // the browser puts the caret at the end after the first focus)
            const el = e.currentTarget;
            requestAnimationFrame(() => {
              if (el.value === from) el.setSelectionRange(from.lastIndexOf('/') + 1, from.length);
            });
          }}
          onChange={(e) => {
            setTo(e.target.value);
            setErr(null);
          }}
          onKeyDown={(e) => e.key === 'Enter' && void submit()}
        />
        {err && (
          <div id="cs-move-error" role="alert" className="text-[12px] leading-snug text-st-error selectable">
            {err}
          </div>
        )}
        {checkErr ? (
          <div role="alert" className="text-[12px] leading-snug text-st-error selectable">
            {checkErr}
          </div>
        ) : busy === null ? (
          <div role="status" className="flex items-center gap-1.5 text-[12px] text-faint">
            <LoaderCircle size={12} className="anim-spin" aria-hidden />
            {t.dialogs.moveChecking}
          </div>
        ) : busy.length ? (
          <div role="status" className="rounded-[6px] border border-line-strong px-3 py-2 text-[13px]">
            <div className="flex items-start gap-2">
              <TriangleAlert size={14} className="mt-0.5 shrink-0 text-st-waiting" aria-hidden />
              <span>{t.dialogs.moveBusy}</span>
            </div>
            <ul className="mt-1.5 space-y-0.5 pl-[22px]" data-testid="move-busy">
              {busy.map((b) => (
                <li key={`${b.kind}:${b.name}:${b.pid ?? ''}`} className="mono text-[12px] text-muted">
                  {b.kind === 'tmux' ? b.name : t.dialogs.moveBusyProcess(b.name, b.pid ?? 0)}
                </li>
              ))}
            </ul>
          </div>
        ) : null}
      </div>
    </Modal>
  );
}

function NewTask({ repo }: { repo: string }) {
  const [name, setName] = useState('');
  const [base, setBase] = useState('');
  const [start, setStart] = useState(true);
  const [busy, setBusy] = useState(false);
  const branch = branchFromName(name);
  const submit = async () => {
    if (!branch || busy) return;
    setBusy(true);
    const ok = await createTask(repo, branch, base.trim() || null, start);
    setBusy(false);
    if (ok) close();
  };
  return (
    <Modal
      open
      onClose={close}
      title={t.worktrees.dialogTitle}
      width={520}
      footer={
        <>
          <Button data-ui="dialog.newTask.cancel" onClick={close}>
            {t.actions.cancel}
          </Button>
          <Button
            data-ui="dialog.newTask.create"
            variant="primary"
            disabled={!branch || busy}
            onClick={() => void submit()}
          >
            {busy ? t.worktrees.creating : t.actions.create}
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        <p className="text-[12px] leading-relaxed text-muted">
          {t.worktrees.dialogHint(shortPath(repo, useData.getState().hello?.home ?? null))}
        </p>
        <label htmlFor="cs-task-name" className="block text-[12px] text-muted">
          {t.worktrees.name}
        </label>
        <input
          id="cs-task-name"
          autoFocus
          className={inputCls}
          value={name}
          placeholder={t.worktrees.namePh}
          onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && void submit()}
        />
        <div className="text-[12px] text-faint">
          {branch ? (
            <>
              {t.worktrees.branchWillBe} <span className="mono text-muted">{branch}</span>
              {', '}
              {t.worktrees.folderWillBe}{' '}
              <span className="mono text-muted">.claude/worktrees/{branch.replace(/\//g, '-')}</span>
            </>
          ) : (
            t.worktrees.nameRule
          )}
        </div>
        <label htmlFor="cs-task-base" className="block text-[12px] text-muted">
          {t.worktrees.base}
        </label>
        <input
          id="cs-task-base"
          className={`${inputCls} font-mono text-[12px]`}
          value={base}
          placeholder={t.worktrees.basePh}
          onChange={(e) => setBase(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && void submit()}
        />
        <label className="flex items-center gap-2 text-[13px]">
          <input
            data-ui="dialog.newTask.startClaude"
            type="checkbox"
            checked={start}
            onChange={(e) => setStart(e.target.checked)}
            className="accent-[var(--accent)]"
          />
          {t.worktrees.startClaude}
        </label>
      </div>
    </Modal>
  );
}

function Clone() {
  const home = useData((d) => d.hello?.home ?? '~');
  const [url, setUrl] = useState('');
  const [dest, setDest] = useState(`${home}/projects/`);
  const [touched, setTouched] = useState(false);
  const onUrl = (u: string) => {
    setUrl(u);
    if (!touched) {
      const name =
        u
          .replace(/\/+$/, '')
          .split(/[/:]/)
          .pop()
          ?.replace(/\.git$/, '') ?? '';
      setDest(`${home}/projects/${name}`);
    }
  };
  const ok = /^(https?:\/\/|git@|ssh:\/\/|git:\/\/)\S+$/.test(url) && dest.length > 1;
  return (
    <Modal
      open
      onClose={close}
      title={t.dialogs.cloneTitle}
      footer={
        <>
          <Button data-ui="dialog.clone.cancel" onClick={close}>
            {t.actions.cancel}
          </Button>
          <Button
            data-ui="dialog.clone.start"
            variant="primary"
            disabled={!ok}
            onClick={() => {
              close();
              A.cloneRepo(url, dest);
            }}
          >
            {t.dialogs.cloneAction}
          </Button>
        </>
      }
    >
      <div className="space-y-2 text-[13px]">
        <label htmlFor="cs-clone-url" className="block text-[12px] text-muted">
          {t.dialogs.cloneUrl}
        </label>
        <input
          id="cs-clone-url"
          autoFocus
          className={`${inputCls} font-mono text-[12px]`}
          value={url}
          placeholder="https://github.com/user/repo.git"
          onChange={(e) => onUrl(e.target.value)}
        />
        <label htmlFor="cs-clone-dest" className="block pt-1 text-[12px] text-muted">
          {t.dialogs.cloneDest}
        </label>
        <input
          id="cs-clone-dest"
          className={`${inputCls} font-mono text-[12px]`}
          value={dest}
          onChange={(e) => {
            setTouched(true);
            setDest(e.target.value);
          }}
        />
      </div>
    </Modal>
  );
}

function Paste({ d }: { d: Extract<Dialog, { kind: 'paste' }> }) {
  const lines = d.text.split(/\r\n|\r|\n/);
  return (
    <Modal
      open
      onClose={close}
      title={t.term.pasteTitle}
      width={560}
      footer={
        <>
          <Button data-ui="dialog.paste.cancel" onClick={close}>
            {t.actions.cancel}
          </Button>
          <Button
            data-ui="dialog.paste.ok"
            variant="primary"
            autoFocus
            onClick={() => {
              close();
              d.onConfirm();
            }}
          >
            {t.actions.paste}
          </Button>
        </>
      }
    >
      <div className="mb-2 text-[13px]">{t.term.pasteBody(lines.length)}</div>
      <pre className="max-h-60 overflow-auto rounded-[6px] border border-line bg-base p-3 font-mono text-[12px] text-muted">
        {lines.slice(0, 30).join('\n')}
        {lines.length > 30 ? `\n… (+${lines.length - 30})` : ''}
      </pre>
    </Modal>
  );
}

export function Dialogs() {
  const d = useUi((u) => u.dialog);
  if (!d) return null;
  switch (d.kind) {
    case 'confirm':
      return <Confirm d={d} />;
    case 'prompt':
      return <Prompt d={d} />;
    case 'info':
      return (
        <Modal
          open
          onClose={close}
          title={d.title}
          width={460}
          footer={
            <Button data-ui="dialog.info.ok" variant="primary" autoFocus onClick={close}>
              {t.actions.ok}
            </Button>
          }
        >
          {d.body ?? null}
        </Modal>
      );
    case 'newChat':
      return <NewChat />;
    case 'addAccount':
      return <AddAccountDialog />;
    case 'editAccount':
      return <EditAccountDialog id={d.account} />;
    case 'accountLogin':
      return <AccountLoginDialog />;
    case 'createProject':
      return <CreateProject />;
    case 'moveProject':
      return <MoveProject from={d.path} />;
    case 'newTask':
      return <NewTask repo={d.repo} />;
    case 'clone':
      return <Clone />;
    case 'paste':
      return <Paste d={d} />;
  }
}

function ToastItem({ toast }: { toast: Toast }) {
  useEffect(() => {
    const id = setTimeout(() => useUi.getState().dismissToast(toast.id), toast.ttl);
    return () => clearTimeout(id);
  }, [toast.id, toast.ttl]);
  const Icon = toast.kind === 'error' ? TriangleAlert : toast.kind === 'success' ? CheckCircle2 : Info;
  const color =
    toast.kind === 'error' ? 'text-st-error' : toast.kind === 'success' ? 'text-st-idle' : 'text-st-busy';
  return (
    <div
      role={toast.kind === 'error' ? 'alert' : 'status'}
      className="anim-slide flex min-w-[300px] max-w-[440px] items-start gap-2.5 rounded-[10px] border border-line-strong bg-elevated py-2.5 pl-3 pr-2 text-[13px] leading-snug shadow-pop"
    >
      <Icon size={16} className={`mt-0.5 shrink-0 ${color}`} aria-hidden />
      <div className="min-w-0 flex-1 selectable">{toast.text}</div>
      {toast.action && (
        <button
          data-ui="toast.action"
          className="shrink-0 rounded-[4px] px-1 font-semibold text-accent-text hover:underline"
          onClick={() => {
            toast.action?.run();
            useUi.getState().dismissToast(toast.id);
          }}
        >
          {toast.action.label}
        </button>
      )}
      <button
        data-ui="toast.close"
        aria-label={t.actions.close}
        className="shrink-0 rounded-[4px] p-0.5 text-muted hover:bg-hover hover:text-fg"
        onClick={() => useUi.getState().dismissToast(toast.id)}
      >
        <X size={14} aria-hidden />
      </button>
    </div>
  );
}

export function Toasts() {
  const toasts = useUi((u) => u.toasts);
  return (
    <div className="pointer-events-none fixed bottom-8 right-4 z-[60] flex flex-col items-end gap-2">
      {toasts.map((x) => (
        <div key={x.id} className="pointer-events-auto">
          <ToastItem toast={x} />
        </div>
      ))}
    </div>
  );
}
