import type { ViewOrientation } from './model';
import type { PanelScreen } from './panel-screen';
import type { ScreenSize } from './preview-screen';

export const canvasAlignments = ['start', 'center', 'end'] as const;
const alignmentOffset = { start: 0, center: 0.5, end: 1 } as const;
export type CanvasAlignment = typeof canvasAlignments[number];

export type PageCanvas = ScreenSize & {
  mode: 'fit' | 'stretch' | 'responsive';
  alignX: CanvasAlignment;
  alignY: CanvasAlignment;
  letterboxColor: string;
};

export function defaultPageCanvas(view: ViewOrientation): PageCanvas {
  const size = view === 'landscape' ? { width: 760, height: 280 } : { width: 320, height: 720 };
  return { ...size, mode: 'fit', alignX: 'center', alignY: 'center', letterboxColor: '#111417' };
}

export function phoneCanvasSize(phone: PanelScreen | null | undefined, view: ViewOrientation): ScreenSize | undefined {
  return phone?.orientation === view ? phone.workArea : undefined;
}

export function placePageCanvas(canvas: PageCanvas, area: ScreenSize) {
  if (canvas.mode === 'responsive') return { x: 0, y: 0, scaleX: 1, scaleY: 1 };
  const scaleX = area.width / canvas.width;
  const scaleY = area.height / canvas.height;
  if (canvas.mode === 'stretch') return { x: 0, y: 0, scaleX, scaleY };
  const scale = Math.min(scaleX, scaleY);
  return {
    x: Math.max(0, area.width - canvas.width * scale) * alignmentOffset[canvas.alignX],
    y: Math.max(0, area.height - canvas.height * scale) * alignmentOffset[canvas.alignY],
    scaleX: scale,
    scaleY: scale,
  };
}

export const maxCanvasDimension = 16_384;

export function isCanvasDimension(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= maxCanvasDimension;
}

export function isPageCanvas(value: unknown): value is PageCanvas {
  if (!value || typeof value !== 'object') return false;
  const canvas = value as Partial<PageCanvas>;
  return Object.keys(canvas).length === 6
    && isCanvasDimension(canvas.width) && isCanvasDimension(canvas.height)
    && (canvas.mode === 'fit' || canvas.mode === 'stretch' || canvas.mode === 'responsive')
    && canvasAlignments.some(option => option === canvas.alignX)
    && canvasAlignments.some(option => option === canvas.alignY)
    && typeof canvas.letterboxColor === 'string' && /^#[\da-f]{6}$/i.test(canvas.letterboxColor);
}
