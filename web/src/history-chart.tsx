import { memo, useEffect, useMemo, useRef, useState } from 'react';
import { formatMetricNumber, type SeriesPoint } from './model';

type Scale = { min: number; max: number };

function chartScale(series: SeriesPoint[] | undefined, unit: string): Scale | undefined {
  let low = Infinity;
  let high = -Infinity;
  for (const [, value] of series ?? []) {
    if (value === null) continue;
    low = Math.min(low, value);
    high = Math.max(high, value);
  }
  if (low === Infinity) return;
  if (unit === '%' && low >= 0 && high <= 100) return { min: 0, max: 100 };
  const padding = Math.max((high - low) * .15, Math.abs(high) * .02, .1);
  const from = low >= 0 ? Math.max(0, low - padding) : low - padding;
  const to = high + padding;
  const base = 10 ** Math.floor(Math.log10(to - from));
  const step = (to - from) / base < 2 ? base / 5 : base / 2;
  return { min: Math.floor(from / step) * step, max: Math.ceil(to / step) * step };
}

function drawHistory(canvas: HTMLCanvasElement, width: number, height: number,
  series: SeriesPoint[] | undefined, scale: Scale | undefined, color: string) {
  const density = Math.min(window.devicePixelRatio || 1, 2);
  const pixelWidth = Math.round(width * density);
  const pixelHeight = Math.round(height * density);
  if (canvas.width !== pixelWidth) canvas.width = pixelWidth;
  if (canvas.height !== pixelHeight) canvas.height = pixelHeight;
  const context = canvas.getContext('2d');
  if (!context) return;
  const edge = 3;
  const plotWidth = width - edge * 2;
  const plotHeight = height - edge * 2;
  context.setTransform(density, 0, 0, density, 0, 0);
  context.clearRect(0, 0, width, height);
  if (plotWidth <= 0 || plotHeight <= 0) return;
  context.strokeStyle = '#8ba2b13a';
  context.lineWidth = 1;
  context.setLineDash([2, 3]);
  context.beginPath();
  for (const division of [0, .5, 1]) {
    const y = edge + plotHeight * division;
    context.moveTo(edge, y);
    context.lineTo(width - edge, y);
  }
  for (const division of [.25, .5, .75]) {
    const x = edge + plotWidth * division;
    context.moveTo(x, edge);
    context.lineTo(x, height - edge);
  }
  context.stroke();
  context.setLineDash([]);
  if (!series || !scale) return;

  const gradient = context.createLinearGradient(0, edge, 0, height - edge);
  gradient.addColorStop(0, `${color}46`);
  gradient.addColorStop(1, `${color}0a`);
  context.lineJoin = 'round';
  context.lineCap = 'round';
  context.strokeStyle = color;
  context.lineWidth = 1.6;
  const origin = height - edge;
  let segment: [number, number][] = [];
  let last: [number, number] | undefined;

  function mark(point: [number, number], radius: number) {
    const ctx = context!;
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.arc(point[0], point[1], radius, 0, 2 * Math.PI);
    ctx.fill();
  }

  function drawSegment() {
    if (!segment.length) return;
    if (segment.length === 1) {
      mark(segment[0], 1.6);
    } else {
      const ctx = context!;
      const [first] = segment;
      const end = segment[segment.length - 1];
      const line = new Path2D();
      line.moveTo(...first);
      for (let index = 1; index < segment.length; index++) line.lineTo(...segment[index]);
      const area = new Path2D(line);
      area.lineTo(end[0], origin);
      area.lineTo(first[0], origin);
      area.closePath();
      ctx.fillStyle = gradient;
      ctx.fill(area);
      ctx.stroke(line);
    }
    segment = [];
  }

  for (const [time, value] of series) {
    if (value === null) {
      drawSegment();
    } else {
      const fraction = Math.max(0, Math.min(1, (value - scale.min) / (scale.max - scale.min)));
      last = [edge + plotWidth * time / 1000, origin - plotHeight * fraction];
      segment.push(last);
    }
  }
  drawSegment();
  if (last) mark(last, 2.4);
}

export const HistoryChart = memo(function HistoryChart({ series, unit, minutes, color, waiting }: {
  series?: SeriesPoint[]; unit: string; minutes: number; color: string; waiting: string;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [[width, height], setSize] = useState<[number, number]>([0, 0]);
  const scale = useMemo(() => chartScale(series, unit), [series, unit]);

  useEffect(() => {
    const element = canvas.current;
    if (!element) return;
    const measure = () => setSize(previous => {
      const next: [number, number] = [element.clientWidth, element.clientHeight];
      return next[0] === previous[0] && next[1] === previous[1] ? previous : next;
    });
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    measure();
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (canvas.current && width && height) drawHistory(canvas.current, width, height, series, scale, color);
  }, [width, height, series, scale, color]);

  const top = scale && `${formatMetricNumber(scale.max)}${unit ? ` ${unit}` : ''}`;
  const bottom = scale && formatMetricNumber(scale.min);
  return <span className="metric-history" role="img" aria-label={scale
    ? `График за ${minutes} мин, шкала от ${bottom} до ${top}` : `График за ${minutes} мин. ${waiting}`}>
    <span className="metric-history-plot">
      <canvas ref={canvas} aria-hidden="true" />
      {!scale && <span className="metric-history-wait" aria-hidden="true">{waiting}</span>}
    </span>
    {scale && <span className="metric-history-scale" aria-hidden="true"><span>{top}</span><span>{bottom}</span></span>}
    <span className="metric-history-time" aria-hidden="true"><span>−{minutes} мин</span><span>Сейчас</span></span>
  </span>;
});
