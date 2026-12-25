// Turns every `.anim-spin` icon (theme/motion.css) from one timer: 12 steps, 1.2 s a turn (DESIGN §5.6).
// Not a CSS animation: an endless one makes Chromium produce a frame on every refresh of the monitor for as long as
// some chat is busy, even with steps(). Between the ticks of a timer nothing is drawn.
const STEPS = 12;
const TURN_MS = 1200;

type SpinnerDocument = Pick<Document, 'hidden' | 'getElementsByClassName'>;

export function startSpinner(
  doc: SpinnerDocument = document,
  reduced: Pick<MediaQueryList, 'matches'> = window.matchMedia('(prefers-reduced-motion: reduce)'),
): () => void {
  const icons = doc.getElementsByClassName('anim-spin') as HTMLCollectionOf<HTMLElement>; // live
  let step = 0;
  const timer = setInterval(() => {
    if (doc.hidden || reduced.matches || !icons.length) return;
    step = (step + 1) % STEPS;
    const angle = `${(step * 360) / STEPS}deg`;
    // a variable, not `transform`: when the class goes away (a refresh button that finished) the icon stands straight
    for (let i = 0; i < icons.length; i++) icons[i]!.style.setProperty('--spin', angle);
  }, TURN_MS / STEPS);
  return () => clearInterval(timer);
}
