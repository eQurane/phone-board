export const navigationIndicators = { dots: 'Точки', numbers: 'Номера', names: 'Названия' } as const;
export const navigationPositions = { top: 'Сверху', bottom: 'Снизу' } as const;
export const navigationVisibilityModes = { always: 'Всегда видна', autoHide: 'Автоскрытие', hidden: 'Скрыта' } as const;
export const navigationPlacements = { separate: 'Отдельная область', overlay: 'Поверх содержимого' } as const;

export type DashboardNavigation = {
  indicator: keyof typeof navigationIndicators;
  position: keyof typeof navigationPositions;
  visibility: keyof typeof navigationVisibilityModes;
  placement: keyof typeof navigationPlacements;
  showArrows: boolean;
  showCountdown: boolean;
};

export const defaultDashboardNavigation: Readonly<DashboardNavigation> = {
  indicator: 'dots', position: 'bottom', visibility: 'always', placement: 'separate',
  showArrows: false, showCountdown: false,
};

export function reservedNavigation(count: number, settings = defaultDashboardNavigation) {
  return count > 1 && settings.visibility === 'always' && settings.placement === 'separate'
    ? settings.position : undefined;
}

function isOption(value: unknown, options: object): boolean {
  return typeof value === 'string' && Object.hasOwn(options, value);
}

export function isDashboardNavigation(value: unknown): value is DashboardNavigation {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const settings = value as Record<string, unknown>;
  return Object.keys(settings).length === 6
    && isOption(settings.indicator, navigationIndicators) && isOption(settings.position, navigationPositions)
    && isOption(settings.visibility, navigationVisibilityModes) && isOption(settings.placement, navigationPlacements)
    && typeof settings.showArrows === 'boolean' && typeof settings.showCountdown === 'boolean';
}

export function sameDashboardNavigation(first = defaultDashboardNavigation, second = defaultDashboardNavigation): boolean {
  return first.indicator === second.indicator && first.position === second.position
    && first.visibility === second.visibility && first.placement === second.placement
    && first.showArrows === second.showArrows && first.showCountdown === second.showCountdown;
}
