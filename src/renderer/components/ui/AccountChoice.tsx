// Which Claude Code account a new chat starts on (BACKLOG 23): the new-chat dialog and the project panel. Shown only
// when there is more than one account. A radio group: one tab stop, arrows move the choice; an account without a
// login cannot be picked.
import type { KeyboardEvent as ReactKeyboardEvent } from 'react';
import { t } from '../../i18n/ru';
import { accountName, several } from '../../lib/accounts';
import { useData } from '../../stores/data';
import { AccountBadge } from './AccountBadge';

export function AccountChoice({
  value,
  onChange,
  className = '',
}: {
  value: string;
  onChange: (id: string) => void;
  className?: string;
}) {
  const list = useData((d) => d.accounts);
  if (!list || !several(list)) return null;
  const usable = list.accounts.filter((a) => a.loggedIn || a.id === value);
  const move = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    const step =
      e.key === 'ArrowRight' || e.key === 'ArrowDown'
        ? 1
        : e.key === 'ArrowLeft' || e.key === 'ArrowUp'
          ? -1
          : 0;
    if (!step || !usable.length) return;
    e.preventDefault();
    const i = usable.findIndex((a) => a.id === value);
    const next = usable[(i + step + usable.length) % usable.length] as (typeof usable)[number];
    onChange(next.id);
    e.currentTarget.querySelector<HTMLElement>(`[data-account="${next.id}"]`)?.focus();
  };
  return (
    <div
      className={`flex flex-wrap items-center gap-1.5 ${className}`}
      role="radiogroup"
      aria-label={t.accounts.chatAccount}
      onKeyDown={move}
    >
      <span className="mr-1 text-[12px] text-muted" aria-hidden>
        {t.accounts.chatAccount}
      </span>
      {list.accounts.map((a) => (
        <button
          data-ui="accountChoice.account"
          key={a.id}
          type="button"
          role="radio"
          data-account={a.id}
          aria-checked={value === a.id}
          tabIndex={value === a.id ? 0 : -1}
          disabled={!a.loggedIn}
          title={a.loggedIn ? (a.email ?? undefined) : t.accounts.notLoggedIn}
          className={`flex h-7 items-center gap-1.5 rounded-[6px] border pl-1.5 pr-2.5 text-[12px] transition-colors duration-100 disabled:cursor-not-allowed disabled:opacity-45 ${value === a.id ? 'border-accent bg-selected font-semibold text-fg' : 'border-control text-muted hover:bg-hover hover:text-fg'}`}
          onClick={() => onChange(a.id)}
        >
          <AccountBadge a={a} />
          {accountName(list, a.id)}
        </button>
      ))}
    </div>
  );
}
