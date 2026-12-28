export type DashboardWorkspace = {
  showBrand: boolean;
  showStatus: boolean;
  showPageName: boolean;
  avoidCutout: boolean;
  padding: number;
  gap: number;
  cardRadius: number;
};

export type PageBackground =
  | { kind: 'solid'; color: string }
  | { kind: 'linear'; color: string; endColor: string; angle: number }
  | { kind: 'radial'; color: string; endColor: string };

export type PageAppearance = { background: PageBackground; cardOpacity: number };

export const defaultWorkspace: DashboardWorkspace = {
  showBrand: true, showStatus: true, showPageName: false, avoidCutout: true, padding: 20, gap: 10, cardRadius: 12,
};
export const defaultPageAppearance: PageAppearance = {
  background: { kind: 'solid', color: '#111417' }, cardOpacity: 100,
};
export const maxWorkspacePadding = 64;
export const maxGridGap = 64;
export const maxCardRadius = 48;

export function isDashboardWorkspace(value: unknown): value is DashboardWorkspace {
  return isObject(value) && Object.keys(value).length === 7
    && typeof value.showBrand === 'boolean' && typeof value.showStatus === 'boolean'
    && typeof value.showPageName === 'boolean' && typeof value.avoidCutout === 'boolean'
    && isIntegerInRange(value.padding, maxWorkspacePadding) && isIntegerInRange(value.gap, maxGridGap)
    && isIntegerInRange(value.cardRadius, maxCardRadius);
}

export function isPageAppearance(value: unknown): value is PageAppearance {
  if (!isObject(value) || Object.keys(value).length !== 2 || !isIntegerInRange(value.cardOpacity, 100)) return false;
  const background = value.background;
  if (!isObject(background) || !isHexColor(background.color)) return false;
  const keys = Object.keys(background).length;
  if (background.kind === 'solid') return keys === 2;
  if (!isHexColor(background.endColor)) return false;
  if (background.kind === 'radial') return keys === 3;
  return background.kind === 'linear' && keys === 4 && isIntegerInRange(background.angle, 360);
}

export function pageBackgroundCss(background: PageBackground): string {
  switch (background.kind) {
    case 'solid': return background.color;
    case 'linear': return `linear-gradient(${background.angle}deg, ${background.color}, ${background.endColor})`;
    case 'radial': return `radial-gradient(ellipse, ${background.color}, ${background.endColor})`;
  }
}

function isObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function isIntegerInRange(value: unknown, max: number): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= max;
}

function isHexColor(value: unknown): value is string {
  return typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value);
}
