// The badge of a Claude Code account (BACKLOG 23): one or two characters in the account's color on its tint, so
// accounts tell apart at a glance in the status bar, the session list, tabs and the chat's bar (DESIGN.md §5.2).
// A square, not a circle: status icons are round, and a badge never means a state.
import type { AccountColor } from '@shared/model';
import { accountColor, accountMark } from '../../lib/accounts';
import type { BadgeAccount } from '../../lib/accounts';

const TONE: Record<AccountColor, string> = {
  gray: 'bg-acc-gray-soft text-acc-gray',
  violet: 'bg-acc-violet-soft text-acc-violet',
  teal: 'bg-acc-teal-soft text-acc-teal',
  pink: 'bg-acc-pink-soft text-acc-pink',
  indigo: 'bg-acc-indigo-soft text-acc-indigo',
  lime: 'bg-acc-lime-soft text-acc-lime',
};

const SIZE = {
  sm: 'h-4 min-w-4 rounded-[4px] px-[3px] text-[10px]',
  md: 'h-5 min-w-5 rounded-[4px] px-1 text-[12px]',
  lg: 'h-7 min-w-7 rounded-[6px] px-1.5 text-[15px]',
};

/** label: where no name stands next to the badge (a session row, a tab), what a screen reader says */
export function AccountBadge({
  a,
  size = 'sm',
  label,
}: {
  a: Pick<BadgeAccount, 'name' | 'color' | 'mark'>;
  size?: keyof typeof SIZE;
  label?: string;
}) {
  return (
    <span
      className={`inline-flex shrink-0 select-none items-center justify-center font-semibold leading-none ${SIZE[size]} ${TONE[accountColor(a)]}`}
      {...(label ? { role: 'img', 'aria-label': label } : { 'aria-hidden': true })}
      data-account-color={accountColor(a)}
    >
      {accountMark(a)}
    </span>
  );
}
