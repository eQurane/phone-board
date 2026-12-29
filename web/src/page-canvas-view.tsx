import { useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { placePageCanvas, type PageCanvas } from './page-canvas';
import type { ScreenSize } from './preview-screen';
import './page-canvas.css';

export type CanvasWarnings = { text: boolean; controls: boolean };

export function PageCanvasView({ canvas, children, onWorkAreaChange, onWarningsChange }: {
  canvas: PageCanvas;
  children: ReactNode | ((area: ScreenSize) => ReactNode);
  onWorkAreaChange?: (area: ScreenSize) => void;
  onWarningsChange?: (warnings: CanvasWarnings) => void;
}) {
  const viewport = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const [area, setArea] = useState<ScreenSize>();
  const placement = area && placePageCanvas(canvas, area);
  const responsive = canvas.mode === 'responsive';

  useLayoutEffect(() => {
    const element = viewport.current!;
    const observer = new ResizeObserver(([entry]) => {
      const { width, height } = entry.contentRect;
      if (width <= 0 || height <= 0) return;
      setArea(previous => previous?.width === width && previous.height === height ? previous : { width, height });
      onWorkAreaChange?.({ width: Math.round(width), height: Math.round(height) });
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [onWorkAreaChange]);

  useLayoutEffect(() => {
    if (placement && content.current && onWarningsChange) {
      const { scaleX, scaleY } = placement;
      const narrowScale = Math.min(scaleX, scaleY);
      const text = [...content.current.querySelectorAll<HTMLElement>(
        '.metric-label, .metric-value, .metric-unit, .metric-detail, .metric-rows, .media-track-text > *, .media-channel-label',
      )].some(element => element.getClientRects().length > 0
        && parseFloat(getComputedStyle(element).fontSize) * narrowScale < 10);
      // Widget text also scales with the outer SVG viewBox, independently of page zoom.
      const smallWidgetText = [...content.current.querySelectorAll<SVGTextElement>('.metric-card > svg text')]
        .some(element => {
          const svg = element.closest<SVGSVGElement>('svg[viewBox]');
          return svg && element.textContent && parseFloat(getComputedStyle(element).fontSize)
            * (svg.getCTM()?.a ?? 1) * narrowScale < 10;
        });
      const controls = [...content.current.querySelectorAll<HTMLElement>('.media-button, .navigation-card, input[type="range"]')]
        .some(element => element.getClientRects().length > 0
          && Math.min(element.offsetWidth * scaleX, element.offsetHeight * scaleY) < 24);
      onWarningsChange({ text: text || smallWidgetText, controls });
    }
  });

  const style: CSSProperties = responsive ? {} : {
    width: canvas.width,
    height: canvas.height,
    visibility: placement ? undefined : 'hidden',
    transform: placement && `translate(${placement.x}px, ${placement.y}px) scale(${placement.scaleX}, ${placement.scaleY})`,
  };

  return <div className={`page-canvas-viewport${responsive ? ' is-responsive' : ''}`} ref={viewport}
    style={responsive ? undefined : { backgroundColor: canvas.letterboxColor }}>
    <div className="page-canvas-content" ref={content} style={style}>
      {typeof children === 'function' ? area && children(area) : children}
    </div>
  </div>;
}
