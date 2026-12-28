import type { ViewOrientation } from './model';
import type { ScreenSize } from './preview-screen';

export type SafeInsets = { top: number; right: number; bottom: number; left: number };

export type PanelScreen = {
  orientation: ViewOrientation;
  width: number;
  height: number;
  density: number;
  workArea?: ScreenSize;
  safeInsets: SafeInsets;
};

export function isPanelScreen(value: unknown): value is PanelScreen {
  if (!value || typeof value !== 'object') return false;
  const screen = value as Partial<PanelScreen>;
  const { orientation, width, height, density, safeInsets, workArea } = screen;
  return (orientation === 'portrait' || orientation === 'landscape')
    && validDimension(width) && validDimension(height)
    && typeof density === 'number' && density >= 0.25 && density <= 10
    && (workArea === undefined || (!!workArea && typeof workArea === 'object'
      && validDimension(workArea.width) && workArea.width <= width
      && validDimension(workArea.height) && workArea.height <= height))
    && isSafeInsets(safeInsets);
}

export function isSafeInsets(value: unknown): value is SafeInsets {
  if (!value || typeof value !== 'object') return false;
  const { top, right, bottom, left } = value as Partial<SafeInsets>;
  return [top, right, bottom, left].every(inset => validDimension(inset, 0));
}

function validDimension(value: unknown, minimum = 1): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= minimum && value <= 16384;
}
