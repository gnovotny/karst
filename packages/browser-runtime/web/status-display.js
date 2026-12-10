const MIN_STATUS_MS = 300;

export function isProgressState(state) {
  return ["checking", "starting", "waiting", "resetting", "backing-up"].includes(state.screen);
}

/**
 * Pace presentation only: one progress status replaces another at most every `MIN_STATUS_MS`,
 * so fast stages do not flicker. Helm's footer status follows the same rule
 * (`createLinkLinePacer`, `packages/helm/src/panel/link-status.ts`); this file is served as is and
 * imports no package, so the two do not share code. A status that arrives sooner waits only for the remainder and is
 * replaced by any later one; every other screen, including the running app, shows at once.
 */
export function createStatusDisplay(render) {
  let shown;
  let shownAt = 0;
  let pending;
  let timer;
  const sameStatus = (a, b) => a?.screen === b.screen && a?.stage === b.stage;
  const show = (state) => {
    shown = state;
    shownAt = performance.now();
    render(state);
  };
  const flush = () => {
    timer = undefined;
    const next = pending;
    pending = undefined;
    show(next);
  };
  return (state) => {
    const wait =
      shown && isProgressState(shown) && isProgressState(state) && !sameStatus(shown, state)
        ? MIN_STATUS_MS - (performance.now() - shownAt)
        : 0;
    if (wait > 0) {
      pending = state;
      timer ??= setTimeout(flush, wait);
      return;
    }
    clearTimeout(timer);
    timer = undefined;
    pending = undefined;
    // An update to the visible status (a new report) keeps its interval running.
    if (sameStatus(shown, state)) {
      shown = state;
      render(state);
    } else show(state);
  };
}
