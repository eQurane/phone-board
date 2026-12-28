export const transitionEffects = ['fade', 'slide', 'none'] as const;
export type TransitionEffect = typeof transitionEffects[number];
export type DashboardTransition = { effect: TransitionEffect; durationMs: number };

export const defaultDashboardTransition: Readonly<DashboardTransition> = { effect: 'fade', durationMs: 300 };
export const transitionDurationLimits = { min: 100, max: 2000 } as const;

export function isTransitionDuration(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value)
    && value >= transitionDurationLimits.min && value <= transitionDurationLimits.max;
}

export function isDashboardTransition(value: unknown): value is DashboardTransition {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const { effect, durationMs } = value as Record<string, unknown>;
  return transitionEffects.some(option => option === effect)
    && isTransitionDuration(durationMs) && Object.keys(value).length === 2;
}
