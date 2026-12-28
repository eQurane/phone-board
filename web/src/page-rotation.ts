import { defaultDashboardRotation, defaultPageRotation, type Dashboard, type ViewOrientation } from './model.ts';

type RotationClock = {
  now: () => number;
  schedule: (callback: () => void, delayMs: number) => () => void;
};

const browserClock: RotationClock = {
  now: () => performance.now(),
  schedule(callback, delayMs) {
    const timeout = setTimeout(callback, delayMs);
    return () => clearTimeout(timeout);
  },
};

type RotationPlan = {
  pageId: string;
  nextPageId: string;
  durationMs: number;
};

function rotationPlan(dashboard: Dashboard | undefined, pageId: string | undefined): RotationPlan | undefined {
  if (!dashboard?.rotation?.enabled) return;
  const { pages } = dashboard;
  const included = pages.filter(page => page.rotation?.included ?? defaultPageRotation.included);
  if (included.length < 2) return;
  const index = Math.max(0, pages.findIndex(page => page.id === pageId));
  const current = pages[index];
  const next = pages.slice(index + 1).find(page => page.rotation?.included ?? defaultPageRotation.included) ?? included[0];
  return {
    pageId: current.id,
    nextPageId: next.id,
    durationMs: (current.rotation?.durationSeconds ?? defaultPageRotation.durationSeconds) * 1000,
  };
}

export function createPageRotation(advance: (pageId: string) => void, clock = browserClock) {
  let plan: RotationPlan | undefined;
  let view: ViewOrientation = 'portrait';
  let currentPageId: string | undefined;
  const pins: Partial<Record<ViewOrientation, string>> = {};
  let interacting = false;
  let transitioning = false;
  let pauseMs = 0;
  let interactionPause = false;
  let pausedFor: number | undefined;
  let timer: { dueAt: number; cancel: () => void } | undefined;

  function remainingMs(): number | undefined {
    return timer ? Math.max(0, timer.dueAt - clock.now()) : pausedFor;
  }

  function isPinned(): boolean {
    return currentPageId !== undefined && pins[view] === currentPageId;
  }

  function schedule(delay: number | undefined, pause = false) {
    interactionPause = pause;
    timer?.cancel();
    timer = undefined;
    pausedFor = undefined;
    if (delay === undefined || !plan || isPinned()) return;
    if (interacting || (transitioning && !pause)) {
      pausedFor = delay;
      return;
    }
    const dueAt = clock.now() + delay;
    function onDeadline() {
      if (timer !== scheduled || !plan) return;
      const remaining = dueAt - clock.now();
      if (remaining > 0) {
        scheduled.cancel = clock.schedule(onDeadline, remaining);
        return;
      }
      timer = undefined;
      if (transitioning) {
        pausedFor = 0;
        return;
      }
      advance(plan.nextPageId);
    }
    const scheduled = { dueAt, cancel: clock.schedule(onDeadline, delay) };
    timer = scheduled;
  }

  return {
    remainingMs,
    isPinned,
    setPinned(pinned: boolean) {
      if (!currentPageId || isPinned() === pinned) return;
      if (pinned) pins[view] = currentPageId;
      else delete pins[view];
      schedule(pinned ? undefined : (pauseMs || plan?.durationMs), !pinned && pauseMs > 0);
    },
    reconcilePinnedPages(dashboards: Record<ViewOrientation, Dashboard>) {
      for (const orientation of ['portrait', 'landscape'] as const) {
        if (pins[orientation] && !dashboards[orientation].pages.some(page => page.id === pins[orientation])) {
          delete pins[orientation];
        }
      }
    },
    manualNavigation() {
      delete pins[view];
      schedule(pauseMs > 0 ? pauseMs : remainingMs() ?? plan?.durationMs, pauseMs > 0);
    },
    isInteracting: () => interacting,
    setInteracting(value: boolean) {
      if (interacting === value) return;
      interacting = value;
      schedule(!value && pauseMs > 0 && plan ? pauseMs : remainingMs(), !value && pauseMs > 0);
    },
    setTransitioning(value: boolean) {
      if (transitioning === value) return;
      transitioning = value;
      schedule(remainingMs(), interactionPause);
    },
    update(dashboard: Dashboard | undefined, pageId: string | undefined, active: boolean,
      orientation: ViewOrientation = 'portrait') {
      const nextPlan = active ? rotationPlan(dashboard, pageId) : undefined;
      const samePage = view === orientation && plan?.pageId === nextPlan?.pageId && plan?.durationMs === nextPlan?.durationMs;
      view = orientation;
      currentPageId = dashboard && (dashboard.pages.find(page => page.id === pageId) ?? dashboard.pages[0])?.id;
      if (pins[view] !== currentPageId) delete pins[view];
      plan = nextPlan;
      pauseMs = (dashboard?.rotation?.interactionPauseSeconds ?? defaultDashboardRotation.interactionPauseSeconds) * 1000;
      if (!samePage || remainingMs() === undefined) schedule(plan?.durationMs);
    },
  };
}
