type GuardWindow = Pick<Window, 'addEventListener' | 'removeEventListener' | 'setTimeout' | 'clearTimeout'> & {
  history: Pick<History, 'state' | 'pushState' | 'replaceState'>; location: {href: string};
};
export const backGuardMs = 2500;

/**
 * A back swipe on the first screen closes the installed app, and opening it again reloads everything.
 * Keep one extra history entry so the first back only warns; a second back within backGuardMs leaves.
 */
export function guardBack(win: GuardWindow, warn: (visible: boolean) => void) {
  let leaving = false;
  let url = win.location.href;
  let timer: number | undefined;
  const guarded = () => Boolean((win.history.state as {ebwGuard?: boolean} | null)?.ebwGuard);
  // Browsers skip entries that were added without a tap, so arm from a tap only.
  const arm = () => {
    url = win.location.href;
    if (!leaving && !guarded()) win.history.pushState({ebwGuard: true}, '', url);
  };
  const back = () => {
    if (guarded()) return;
    win.history.replaceState(win.history.state, '', url);
    leaving = true;
    warn(true);
    win.clearTimeout(timer);
    timer = win.setTimeout(() => { leaving = false; warn(false); }, backGuardMs);
  };
  win.addEventListener('pointerup', arm);
  win.addEventListener('click', arm);
  win.addEventListener('popstate', back);
  return () => {
    win.clearTimeout(timer);
    win.removeEventListener('pointerup', arm);
    win.removeEventListener('click', arm);
    win.removeEventListener('popstate', back);
  };
}
