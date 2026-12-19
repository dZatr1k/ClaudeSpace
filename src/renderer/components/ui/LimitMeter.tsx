// A subscription limit as «5 ч ▬▬▭▭ 34%»: the status bar and the account list show the same meters.
import { formatPct } from '../../lib/limits';
import type { StatusBarLimit } from '../../lib/limits';

const LEVEL = { normal: '', warning: 'font-medium text-st-waiting', critical: 'font-medium text-st-error' };

/** The fill takes the text color, so it follows hover, offline and the limit's level. `cells`: label, meter and
 * percent become three cells of the parent grid, so meters on several lines line up. */
export function LimitMeter({ b, cells = false }: { b: StatusBarLimit; cells?: boolean }) {
  return (
    <span
      className={`${cells ? 'contents' : 'flex items-center gap-1'} ${LEVEL[b.severity]}`}
      data-limit={b.label}
    >
      {b.label}
      <span
        className={`relative h-1 overflow-hidden rounded-full bg-line-strong ${cells ? 'w-full' : 'w-8'}`}
        aria-hidden
      >
        <span
          className="absolute inset-y-0 left-0 rounded-full bg-current"
          style={{ width: `${Math.min(100, Math.max(0, b.percent))}%` }}
        />
      </span>
      {formatPct(b.percent)}
    </span>
  );
}
