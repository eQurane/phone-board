import { defaultPageRotation, type Dashboard } from './model.ts';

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
  let timer: (RotationPlan & { dueAt: number; cancel: () => void }) | undefined;

  function remainingMs(): number | undefined {
    return timer && Math.max(0, timer.dueAt - clock.now());
  }

  function onDeadline() {
    if (!timer) return;
    const remaining = timer.dueAt - clock.now();
    if (remaining > 0) {
      timer.cancel = clock.schedule(onDeadline, remaining);
      return;
    }
    const target = timer.nextPageId;
    timer = undefined;
    advance(target);
  }

  return {
    remainingMs,
    update(dashboard: Dashboard | undefined, pageId: string | undefined, active: boolean) {
      const plan = active ? rotationPlan(dashboard, pageId) : undefined;
      if (timer && plan && timer.pageId === plan.pageId && timer.durationMs === plan.durationMs) {
        timer.nextPageId = plan.nextPageId;
        return;
      }
      timer?.cancel();
      timer = plan && {
        ...plan,
        dueAt: clock.now() + plan.durationMs,
        cancel: clock.schedule(onDeadline, plan.durationMs),
      };
    },
  };
}
