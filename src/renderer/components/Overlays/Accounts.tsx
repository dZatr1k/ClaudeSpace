// Claude Code accounts (BACKLOG 23): the «Аккаунты» section of «Система», the add dialog and the sign-in dialog.
// The sign-in runs `claude auth login` on the VM (agent account_login); main opens the link in a window with an empty
// browser profile and hands back the code from the page (loginWindow.ts). Pasting the code by hand covers a sign-in
// done in the user's own browser.
import {
  CheckCircle2,
  Copy,
  ExternalLink,
  LoaderCircle,
  LogIn,
  Monitor,
  MoreHorizontal,
  Pencil,
  Plus,
  RefreshCw,
  Trash2,
  TriangleAlert,
} from 'lucide-react';
import { Fragment, useCallback, useEffect, useState } from 'react';
import type { KeyboardEvent as ReactKeyboardEvent } from 'react';
import type { Account, AccountColor } from '@shared/model';
import { ACCOUNT_COLORS } from '@shared/protocol';
import * as A from '../../actions';
import { AgentCallError, agent, invoke } from '../../bridge';
import { t } from '../../i18n/ru';
import {
  accountColor,
  defaultMark,
  duplicateOf,
  limitsLine,
  loginNote,
  validEmail,
  validMark,
} from '../../lib/accounts';
import type { Tone } from '../../lib/accounts';
import { shortPath } from '../../lib/format';
import { planLabel } from '../../lib/limits';
import { useConn } from '../../stores/conn';
import { home, useData } from '../../stores/data';
import {
  clearCodeError,
  closeLogin,
  openOnVm,
  openWindow,
  startLogin,
  submitCode,
  useLogin,
} from '../../stores/login';
import { useUi } from '../../stores/ui';
import { AccountBadge } from '../ui/AccountBadge';
import { LimitMeter } from '../ui/LimitMeter';
import { Button, IconButton } from '../ui/Button';
import { DropdownMenu } from '../ui/Menu';
import { Modal } from '../ui/Modal';

const T = () => t.accounts;
const TONE: Record<Tone, string> = {
  normal: 'text-muted',
  warning: 'text-st-waiting',
  critical: 'text-st-error',
};
const inputCls =
  'h-8 w-full rounded-[4px] border border-control bg-base px-2.5 text-[13px] outline-none focus:border-accent focus:outline focus:outline-1 focus:outline-accent';
const closeDialog = () => useUi.getState().set({ dialog: null });

function errText(e: unknown): string {
  return e instanceof AgentCallError ? e.message : (e as Error)?.message || String(e);
}

function AccountRow({ a, busy }: { a: Account; busy: boolean }) {
  const limits = useData((d) => d.limitsBy[a.id]);
  const now = Date.now();
  const note = loginNote(a, now);
  const lim = limitsLine(limits, now);
  const plan = planLabel(a.plan, limits?.tier ?? null);
  const menu = [
    {
      uiId: 'menu.account.login',
      label: T().login,
      icon: <LogIn size={14} />,
      run: () => A.openAccountLogin(a.id),
    },
    { uiId: 'menu.account.edit', label: T().edit, icon: <Pencil size={14} />, run: () => A.editAccount(a) },
    ...(a.main
      ? []
      : [
          'sep' as const,
          {
            uiId: 'menu.account.remove',
            label: T().remove,
            icon: <Trash2 size={14} />,
            danger: true,
            run: () => A.removeAccount(a),
          },
        ]),
  ];
  return (
    <li
      className="flex items-center gap-3 border-b border-line py-2.5 last:border-b-0"
      data-testid={`account-${a.id}`}
      aria-current={a.current ? 'true' : undefined}
    >
      <AccountBadge a={a} size="md" />
      <div className="min-w-0 flex-1">
        <div className="flex min-w-0 items-baseline gap-2">
          <span className="truncate text-[13px] font-semibold" title={shortPath(a.dir, home())}>
            {a.name}
          </span>
          {a.current && (
            <span className="shrink-0 text-[12px] font-medium text-accent-text">{T().current}</span>
          )}
          <span className="min-w-0 truncate text-[12px] text-muted">
            {[a.email, plan].filter(Boolean).join(' · ')}
          </span>
        </div>
        <div className="mt-0.5 flex min-w-0 items-center gap-1.5 text-[12px] tnum">
          {note?.needsLogin ? (
            <span className={`flex items-center gap-1 ${TONE[note.tone]}`}>
              <TriangleAlert size={12} aria-hidden />
              {note.text}
            </span>
          ) : (
            <>
              {lim.bars.length ? (
                // the same meters as the status bar, one line per limit with its reset time; the columns (warning
                // sign, label, meter, percent, reset) line up across lines and rows
                <span
                  className="grid min-w-0 grid-cols-[12px_auto_3rem_auto_minmax(0,1fr)] items-center gap-x-1.5 text-muted"
                  title={lim.tip ?? undefined}
                  data-testid="account-limits"
                >
                  {lim.bars.map((b) => (
                    <Fragment key={b.label}>
                      {b.severity === 'normal' ? (
                        <span />
                      ) : (
                        <TriangleAlert
                          size={12}
                          className={TONE[b.severity]}
                          aria-hidden
                          data-testid="limit-warning"
                        />
                      )}
                      <LimitMeter b={b} cells />
                      <span className="truncate pl-1.5 text-faint">{b.reset}</span>
                    </Fragment>
                  ))}
                </span>
              ) : (
                <span
                  className={lim.tone === 'normal' ? 'text-muted' : `font-medium ${TONE[lim.tone]}`}
                  title={lim.tip ?? undefined}
                >
                  {lim.text}
                </span>
              )}
              {note && <span className={TONE[note.tone]}>· {note.text}</span>}
            </>
          )}
          {a.loginPending && <span className="text-faint">· {T().pending}</span>}
        </div>
      </div>
      {note?.needsLogin ? (
        <Button
          data-ui="accounts.login"
          small
          variant="primary"
          onClick={() => A.openAccountLogin(a.id)}
          disabled={busy}
        >
          <LogIn size={13} aria-hidden />
          {T().login}
        </Button>
      ) : (
        !a.current && (
          <Button
            data-ui="accounts.makeCurrent"
            small
            onClick={() => void A.setCurrentAccount(a.id)}
            disabled={busy}
            title={T().makeCurrentTip}
          >
            {T().makeCurrent}
          </Button>
        )
      )}
      <DropdownMenu
        align="end"
        items={menu}
        trigger={
          <IconButton data-ui="accounts.more" title={T().more(a.name)} disabled={busy}>
            <MoreHorizontal size={15} aria-hidden />
          </IconButton>
        }
      />
    </li>
  );
}

export function AccountsPane() {
  const online = useConn((c) => c.state.kind === 'online');
  const list = useData((d) => d.accounts);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const load = useCallback(async (fresh: boolean) => {
    setBusy(true);
    try {
      await A.refreshAccounts(fresh);
      setErr(null);
    } catch (e) {
      setErr(errText(e));
    } finally {
      setBusy(false);
    }
  }, []);
  useEffect(() => {
    if (online) void load(false);
  }, [online, load]);
  return (
    <section data-testid="accounts">
      <div className="mb-1 flex items-center gap-2">
        <h3 className="text-[13px] font-semibold">{T().title}</h3>
        <span className="flex-1" />
        <Button
          data-ui="accounts.refresh"
          small
          onClick={() => void load(true)}
          disabled={busy || !online}
          title={t.system.refresh}
        >
          <RefreshCw size={12} className={busy ? 'anim-spin' : ''} aria-hidden />
          {t.system.refresh}
        </Button>
        <Button
          data-ui="accounts.add"
          small
          variant="primary"
          onClick={() => useUi.getState().set({ dialog: { kind: 'addAccount' } })}
          disabled={!online}
        >
          <Plus size={13} aria-hidden />
          {T().add}
        </Button>
      </div>
      <p className="mb-3 max-w-[60ch] text-[12px] leading-snug text-muted">{T().lead}</p>
      {err && (
        <p className="mb-2 flex items-start gap-1.5 text-[12px] text-st-error" role="alert">
          <TriangleAlert size={13} className="mt-px shrink-0" aria-hidden />
          {T().failed(err)}
        </p>
      )}
      {list ? (
        <ul className="border-t border-line">
          {list.accounts.map((a) => (
            <AccountRow key={a.id} a={a} busy={!online} />
          ))}
        </ul>
      ) : (
        <p className="flex items-center gap-2 text-[13px] text-muted" role="status">
          {online && <LoaderCircle size={13} className="anim-spin" aria-hidden />}
          {online ? T().loading : T().offline}
        </p>
      )}
    </section>
  );
}

export function AddAccountDialog() {
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const emailBad = email.trim() !== '' && !validEmail(email);
  const submit = async () => {
    if (!name.trim() || emailBad || busy) return;
    setBusy(true);
    try {
      const r = await agent('account_create', { name: name.trim(), email: email.trim() || undefined });
      await A.refreshAccounts(true).catch(() => undefined);
      A.openAccountLogin(r.account.id);
    } catch (e) {
      setErr(errText(e));
      setBusy(false);
    }
  };
  return (
    <Modal
      open
      onClose={closeDialog}
      title={T().addTitle}
      width={460}
      footer={
        <>
          <Button data-ui="account.add.cancel" onClick={closeDialog}>
            {t.actions.cancel}
          </Button>
          <Button
            data-ui="account.add.submit"
            variant="primary"
            onClick={() => void submit()}
            disabled={!name.trim() || emailBad || busy}
          >
            {busy && <LoaderCircle size={13} className="anim-spin" aria-hidden />}
            {T().addAndLogin}
          </Button>
        </>
      }
    >
      <form
        className="space-y-3"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <div>
          <label htmlFor="cs-acc-name" className="mb-1 block text-[12px] text-muted">
            {T().name}
          </label>
          <input
            id="cs-acc-name"
            autoFocus
            maxLength={40}
            className={inputCls}
            placeholder={T().namePh}
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        </div>
        <div>
          <label htmlFor="cs-acc-email" className="mb-1 block text-[12px] text-muted">
            {T().email} <span className="text-faint">({T().optional})</span>
          </label>
          <input
            id="cs-acc-email"
            type="email"
            maxLength={254}
            className={inputCls}
            placeholder="email@example.com"
            value={email}
            aria-invalid={emailBad}
            aria-describedby="cs-acc-email-hint"
            onChange={(e) => setEmail(e.target.value)}
          />
          <p
            id="cs-acc-email-hint"
            className={`mt-1 text-[12px] leading-snug ${emailBad ? 'text-st-error' : 'text-faint'}`}
          >
            {emailBad ? T().badEmail : T().emailHint}
          </p>
        </div>
        {err && (
          <p className="flex items-start gap-1.5 text-[12px] text-st-error" role="alert">
            <TriangleAlert size={13} className="mt-px shrink-0" aria-hidden />
            {err}
          </p>
        )}
        <button data-ui="account.add.enter" type="submit" hidden />
      </form>
    </Modal>
  );
}

/** the color swatches: each one is the badge itself in that color; a radio group (one tab stop, arrows move) */
function ColorChoice({
  value,
  mark,
  onChange,
}: {
  value: AccountColor;
  mark: string;
  onChange: (c: AccountColor) => void;
}) {
  const move = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    const step =
      e.key === 'ArrowRight' || e.key === 'ArrowDown'
        ? 1
        : e.key === 'ArrowLeft' || e.key === 'ArrowUp'
          ? -1
          : 0;
    if (!step) return;
    e.preventDefault();
    const n = ACCOUNT_COLORS.length;
    const next = ACCOUNT_COLORS[(ACCOUNT_COLORS.indexOf(value) + step + n) % n] as AccountColor;
    onChange(next);
    e.currentTarget.querySelector<HTMLElement>(`[data-color="${next}"]`)?.focus();
  };
  return (
    <div className="flex flex-wrap gap-1.5" role="radiogroup" aria-labelledby="cs-acc-color" onKeyDown={move}>
      {ACCOUNT_COLORS.map((c) => (
        <button
          data-ui="account.color"
          key={c}
          type="button"
          role="radio"
          data-color={c}
          aria-checked={value === c}
          aria-label={T().colors[c]}
          title={T().colors[c]}
          tabIndex={value === c ? 0 : -1}
          className={`rounded-[8px] p-[3px] transition-colors duration-100 ${value === c ? 'bg-selected shadow-[inset_0_0_0_2px_var(--accent)]' : 'hover:bg-hover'}`}
          onClick={() => onChange(c)}
        >
          <AccountBadge a={{ name: mark, mark, color: c }} size="lg" />
        </button>
      ))}
    </div>
  );
}

export function EditAccountDialog({ id }: { id: string }) {
  const a = useData((d) => d.accounts?.accounts.find((x) => x.id === id));
  const [name, setName] = useState(a?.name ?? '');
  const [mark, setMark] = useState(a?.mark ?? '');
  const [color, setColor] = useState<AccountColor>(a ? accountColor(a) : 'gray');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  if (!a) return null;
  const markBad = !validMark(mark);
  const shown = mark.trim() || defaultMark(name || a.name);
  const ok = name.trim() !== '' && !markBad && !busy;
  const submit = async () => {
    if (!ok) return;
    setBusy(true);
    try {
      const list = await agent('account_edit', {
        account: a.id,
        name: name.trim().slice(0, 40),
        color,
        mark: mark.trim() || null,
      });
      useData.getState().setAccounts(list);
      closeDialog();
    } catch (e) {
      setErr(errText(e));
      setBusy(false);
    }
  };
  return (
    <Modal
      open
      onClose={closeDialog}
      title={T().editTitle(a.name)}
      width={460}
      footer={
        <>
          <Button data-ui="account.edit.cancel" onClick={closeDialog}>
            {t.actions.cancel}
          </Button>
          <Button data-ui="account.edit.save" variant="primary" onClick={() => void submit()} disabled={!ok}>
            {busy && <LoaderCircle size={13} className="anim-spin" aria-hidden />}
            {T().save}
          </Button>
        </>
      }
    >
      <form
        className="space-y-3"
        data-testid="account-edit"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <p className="text-[12px] leading-snug text-muted">{T().editLead}</p>
        <div>
          <label htmlFor="cs-acc-edit-name" className="mb-1 block text-[12px] text-muted">
            {T().name}
          </label>
          <input
            id="cs-acc-edit-name"
            autoFocus
            maxLength={40}
            className={inputCls}
            placeholder={T().namePh}
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        </div>
        <div>
          <label htmlFor="cs-acc-edit-mark" className="mb-1 block text-[12px] text-muted">
            {T().mark}
          </label>
          <div className="flex items-center gap-2">
            <AccountBadge a={{ name: shown, mark: shown, color }} size="lg" />
            <input
              id="cs-acc-edit-mark"
              maxLength={8}
              className={inputCls.replace('w-full', 'w-20')}
              placeholder={defaultMark(name || a.name)}
              value={mark}
              aria-invalid={markBad}
              aria-describedby="cs-acc-edit-mark-hint"
              onChange={(e) => setMark(e.target.value)}
            />
          </div>
          <p
            id="cs-acc-edit-mark-hint"
            className={`mt-1 text-[12px] leading-snug ${markBad ? 'text-st-error' : 'text-faint'}`}
          >
            {markBad ? T().badMark : T().markHint}
          </p>
        </div>
        <div>
          <span id="cs-acc-color" className="mb-1 block text-[12px] text-muted">
            {T().color}
          </span>
          <ColorChoice value={color} mark={shown} onChange={setColor} />
        </div>
        {err && (
          <p className="flex items-start gap-1.5 text-[12px] text-st-error" role="alert">
            <TriangleAlert size={13} className="mt-px shrink-0" aria-hidden />
            {err}
          </p>
        )}
        <button data-ui="account.edit.enter" type="submit" hidden />
      </form>
    </Modal>
  );
}

export function AccountLoginDialog() {
  const flow = useLogin((s) => s.flow);
  const acc = useData((d) => d.accounts?.accounts.find((x) => x.id === flow?.account) ?? null);
  const list = useData((d) => d.accounts);
  const [code, setCode] = useState('');
  if (!flow) return null;
  const close = () => {
    closeLogin();
    closeDialog();
  };
  const { step, url, done, error } = flow;
  const name = acc?.name ?? flow.account;
  const dup = done ? duplicateOf(list, done) : null;
  const footer =
    step === 'done' ? (
      <>
        {done && !done.current && (
          <Button
            data-ui="account.login.makeCurrent"
            onClick={() => {
              close();
              void A.setCurrentAccount(flow.account);
            }}
          >
            {T().makeCurrent}
          </Button>
        )}
        <Button data-ui="account.login.finish" variant="primary" autoFocus onClick={close}>
          {T().finish}
        </Button>
      </>
    ) : step === 'error' ? (
      <>
        <Button data-ui="account.login.errorCancel" onClick={close}>
          {t.actions.cancel}
        </Button>
        <Button data-ui="account.login.retry" variant="primary" onClick={() => void startLogin(flow.account)}>
          {T().retry}
        </Button>
      </>
    ) : (
      <Button data-ui="account.login.cancel" onClick={close}>
        {t.actions.cancel}
      </Button>
    );

  return (
    <Modal open onClose={close} title={T().loginTitle(name)} width={520} footer={footer}>
      <div data-testid="account-login" data-step={step} className="space-y-3 text-[13px]">
        {(step === 'starting' || step === 'checking') && (
          <p className="flex items-center gap-2 text-muted" role="status">
            <LoaderCircle size={14} className="anim-spin" aria-hidden />
            {step === 'starting' ? T().starting : T().checking}
          </p>
        )}
        {step === 'waiting' && url && (
          <>
            {flow.where === 'vm' ? (
              <p className="leading-relaxed" role="status">
                {flow.vm.busy ? (
                  <span className="flex items-center gap-2 text-muted">
                    <LoaderCircle size={14} className="anim-spin" aria-hidden />
                    {T().vmOpening}
                  </span>
                ) : flow.vm.error ? (
                  <span className="flex items-start gap-2 text-st-error">
                    <TriangleAlert size={14} className="mt-0.5 shrink-0" aria-hidden />
                    {T().vmFailed(flow.vm.error)}
                  </span>
                ) : (
                  T().vmWaiting(acc?.email ?? null, flow.vm.browser, flow.vm.private)
                )}
              </p>
            ) : (
              <p className="leading-relaxed" role="status">
                {flow.windowClosed ? T().windowClosed : T().waiting(acc?.email ?? null)}
              </p>
            )}
            <div className="flex flex-wrap gap-2">
              <Button
                data-ui="account.login.onVm"
                small
                onClick={() => void openOnVm()}
                disabled={flow.vm.busy}
                title={T().onVmTip}
              >
                <Monitor size={13} aria-hidden />
                {flow.where === 'vm' && !flow.vm.error ? T().onVmAgain : T().onVm}
              </Button>
              <Button data-ui="account.login.reopen" small onClick={() => void openWindow()}>
                <LogIn size={13} aria-hidden />
                {T().reopen}
              </Button>
              <Button
                data-ui="account.login.inBrowser"
                small
                onClick={() => void invoke('launch.openExternal', { url })}
              >
                <ExternalLink size={13} aria-hidden />
                {T().inBrowser}
              </Button>
              <Button
                data-ui="account.login.copyLink"
                small
                variant="ghost"
                onClick={() => {
                  A.copyText(url);
                  useUi.getState().toast(T().linkCopied, 'success');
                }}
              >
                <Copy size={13} aria-hidden />
                {T().copyLink}
              </Button>
            </div>
            <form
              className="border-t border-line pt-3"
              onSubmit={(e) => {
                e.preventDefault();
                void submitCode(code);
              }}
            >
              <label htmlFor="cs-login-code" className="mb-1 block text-[12px] text-muted">
                {T().code}
              </label>
              <div className="flex gap-2">
                <input
                  id="cs-login-code"
                  className={`${inputCls} font-mono text-[12px]`}
                  placeholder={T().codePh}
                  value={code}
                  autoComplete="off"
                  spellCheck={false}
                  aria-invalid={flow.codeBad}
                  aria-describedby="cs-login-code-hint"
                  onChange={(e) => {
                    setCode(e.target.value);
                    clearCodeError();
                  }}
                />
                <Button
                  data-ui="account.login.submitCode"
                  type="submit"
                  variant="primary"
                  disabled={!code.trim()}
                >
                  {T().submit}
                </Button>
              </div>
              <p
                id="cs-login-code-hint"
                className={`mt-1 text-[12px] leading-snug ${flow.codeBad ? 'text-st-error' : 'text-faint'}`}
              >
                {flow.codeBad ? T().badCode : T().manualHint}
              </p>
            </form>
          </>
        )}
        {step === 'done' && done && (
          <>
            <p className="flex items-start gap-2" role="status">
              <CheckCircle2 size={15} className="mt-0.5 shrink-0 text-st-idle" aria-hidden />
              {T().done(done.email, planLabel(done.plan, null))}
            </p>
            {dup && (
              <p className="flex items-start gap-2 text-st-waiting">
                <TriangleAlert size={14} className="mt-0.5 shrink-0" aria-hidden />
                {T().duplicate(dup.name)}
              </p>
            )}
          </>
        )}
        {step === 'error' && error && (
          <div role="alert" className="space-y-1">
            <p className="flex items-start gap-2 text-st-error">
              <TriangleAlert size={14} className="mt-0.5 shrink-0" aria-hidden />
              <span>
                {T().failedLogin} {error.text}
              </span>
            </p>
            {error.detail && <p className="mono pl-6 text-[12px] text-muted">{error.detail}</p>}
          </div>
        )}
      </div>
    </Modal>
  );
}
