import { createContext, type CSSProperties } from 'react';
import type { SafeInsets } from './panel-screen';

export const noCutoutInsets: SafeInsets = { top: 0, right: 0, bottom: 0, left: 0 };
export const PreviewSafeInsets = createContext<SafeInsets>(noCutoutInsets);

export function cutoutStyle(insets: SafeInsets, avoidCutout: boolean): CSSProperties | undefined {
  return avoidCutout ? {
    '--cutout-top': `${insets.top}px`,
    '--cutout-right': `${insets.right}px`,
    '--cutout-bottom': `${insets.bottom}px`,
    '--cutout-left': `${insets.left}px`,
  } as CSSProperties : undefined;
}
