import type { ViewOrientation } from './model';
import type { PanelScreen } from './panel-screen';

export const previewScreenPresets = {
  'phone-16-9': { label: 'Телефон 16∶9', width: 360, height: 640 },
  'phone-19-5-9': { label: 'Телефон 19,5∶9', width: 360, height: 780 },
  'phone-20-9': { label: 'Телефон 20∶9', width: 360, height: 800 },
  'phone-21-9': { label: 'Телефон 21∶9', width: 360, height: 840 },
  'tablet-16-10': { label: 'Планшет 16∶10', width: 800, height: 1280 },
  'tablet-4-3': { label: 'Планшет 4∶3', width: 768, height: 1024 },
} as const;

export type ScreenSize = { width: number; height: number };
export type PreviewScreen = keyof typeof previewScreenPresets | 'connected' | 'custom';
export const defaultPreviewScreen = 'phone-20-9';

export function previewSize(screen: PreviewScreen, view: ViewOrientation, phone?: PanelScreen | null,
  custom?: ScreenSize): ScreenSize {
  if (screen === 'custom' && custom) return custom;
  if (screen === 'connected' && phone) {
    return orientScreen(phone, phone.orientation === view);
  }
  const preset = previewScreenPresets[screen === 'connected' || screen === 'custom' ? defaultPreviewScreen : screen];
  return orientScreen(preset, view === 'portrait');
}

function orientScreen({ width, height }: ScreenSize, sameOrientation: boolean): ScreenSize {
  return sameOrientation ? { width, height } : { width: height, height: width };
}

export function fitPreviewScale(screen: ScreenSize, available: ScreenSize): number {
  return Math.min(available.width / screen.width, available.height / screen.height, 4);
}

export function stepPreviewScale(scale: number, direction: 'in' | 'out'): number {
  return Math.max(0.001, Math.min(4, scale * (direction === 'in' ? 1.25 : 0.8)));
}
