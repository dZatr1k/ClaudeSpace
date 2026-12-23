// Context menus (right click / ⋯ button) built from a list of items.
import * as CM from '@radix-ui/react-context-menu';
import * as DM from '@radix-ui/react-dropdown-menu';
import { Check } from 'lucide-react';
import type { ReactNode } from 'react';
import { t } from '../../i18n/ru';

export interface MenuItem {
  label: string;
  /** usage stats id (BACKLOG 26), a literal: `menu.<menu>.<item>` */
  uiId: string;
  icon?: ReactNode;
  /** the chosen one of several (the current account): a check after the label */
  checked?: boolean;
  /** keys of the same action */
  hint?: string;
  /** a word about the item's state (a tab: «ждёт ответа») */
  note?: string;
  danger?: boolean;
  disabled?: boolean;
  run: () => void;
}
export type MenuEntry = MenuItem | 'sep';

const itemCls =
  'flex h-7 select-none items-center gap-2 rounded-[4px] px-2 text-[13px] outline-none data-[highlighted]:bg-selected data-[highlighted]:shadow-[inset_0_0_0_1px_var(--border-control)] data-[disabled]:opacity-45';
const contentCls =
  'anim-drop z-50 min-w-[200px] max-w-[440px] rounded-[10px] border border-line-strong bg-elevated p-1 shadow-pop';

/** A menu gives focus back to its trigger when it closes. If the chosen item opened a dialog, that would take the
 * focus away from the dialog's field: leave it where the dialog put it. */
function keepDialogFocus(e: Event) {
  if (document.querySelector('[role="dialog"]')) e.preventDefault();
}

function Items({
  items,
  Item,
  Sep,
}: {
  items: MenuEntry[];
  Item: typeof CM.Item | typeof DM.Item;
  Sep: typeof CM.Separator | typeof DM.Separator;
}) {
  return (
    <>
      {items.map((it, i) =>
        it === 'sep' ? (
          <Sep key={i} className="my-1 h-px bg-line" />
        ) : (
          <Item
            key={i}
            className={`${itemCls} ${it.danger ? 'text-st-error' : ''}`}
            disabled={it.disabled}
            data-ui={it.uiId}
            onSelect={() => it.run()}
          >
            <span className={`flex w-4 shrink-0 justify-center ${it.danger ? '' : 'text-muted'}`} aria-hidden>
              {it.icon}
            </span>
            <span className="min-w-0 flex-1 truncate">{it.label}</span>
            {it.note && <span className="shrink-0 pl-4 text-[12px] text-muted">{it.note}</span>}
            {it.checked && (
              <>
                <Check size={14} className="shrink-0 text-accent-text" aria-hidden />
                <span className="sr-only">{t.actions.chosen}</span>
              </>
            )}
            {it.hint && <span className="mono pl-4 text-[11px] text-faint">{it.hint}</span>}
          </Item>
        ),
      )}
    </>
  );
}

export function ContextMenu({
  items,
  children,
}: {
  items: MenuEntry[] | (() => MenuEntry[]);
  children: ReactNode;
}) {
  const list = typeof items === 'function' ? items : () => items;
  return (
    <CM.Root>
      <CM.Trigger asChild>{children}</CM.Trigger>
      <CM.Portal>
        <CM.Content data-ui-area="menu" className={contentCls} onCloseAutoFocus={keepDialogFocus}>
          <Items items={list()} Item={CM.Item} Sep={CM.Separator} />
        </CM.Content>
      </CM.Portal>
    </CM.Root>
  );
}

export function DropdownMenu({
  items,
  trigger,
  align = 'start',
}: {
  items: MenuEntry[];
  trigger: ReactNode;
  align?: 'start' | 'end';
}) {
  return (
    <DM.Root modal={false}>
      <DM.Trigger asChild>{trigger}</DM.Trigger>
      <DM.Portal>
        <DM.Content
          data-ui-area="menu"
          // twenty open tabs are taller than a small window
          className={`${contentCls} max-h-[var(--radix-dropdown-menu-content-available-height)] overflow-y-auto`}
          align={align}
          sideOffset={4}
          onCloseAutoFocus={keepDialogFocus}
        >
          <Items items={items} Item={DM.Item} Sep={DM.Separator} />
        </DM.Content>
      </DM.Portal>
    </DM.Root>
  );
}
