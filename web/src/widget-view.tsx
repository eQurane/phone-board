import { useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { defaultMonitoring, type MetricReading, type Metrics, type Monitoring } from './model';
import { layerReading, layoutWidget, widgetFontSize, widgetTextWidth, widgetViewport } from './widget-layout';
import { useResource } from './resource-view';
import { ControlShape } from './widget-controls';
import { historyPath, isContainer, presentation, resolveLayer, type Layer, type Overrides, type Widget } from './widgets';

function Shape({ layer, reading, minutes, fontSize }: { layer: Layer; reading?: MetricReading; minutes: number; fontSize: number }) {
  const { kind, w, h } = layer;
  const resource = useResource(layer.resource);
  const { color, text, fraction } = presentation(layer, reading);
  const size = Math.min(w, h);
  const textWidth = layer.widthMode === 'hug' ? widgetTextWidth(text, fontSize) : 0;
  const label = <text x={0} y={h / 2} dominantBaseline="central" fill={color}
    fontSize={fontSize} fontFamily={resource?.family} fontWeight={resource?.family ? 400 : kind === 'value' ? 600 : 500}
    textLength={textWidth || undefined} lengthAdjust={textWidth ? 'spacingAndGlyphs' : undefined}>{text}</text>;
  switch (kind) {
    case 'button': case 'track': case 'artist': case 'playback': case 'cover': case 'volume': case 'sound':
      return <ControlShape layer={layer} fontSize={fontSize} />;
    case 'image': case 'icon': return resource?.url
      ? <image width={w} height={h} href={resource.url} preserveAspectRatio="xMidYMid meet" />
      : <rect width={w} height={h} fill="none" stroke={color} strokeDasharray="5 4" />;
    case 'text': case 'value': return label;
    case 'background': case 'rect': return <rect width={w} height={h} rx={layer.radius} fill={color} />;
    case 'circle': return <circle cx={w / 2} cy={h / 2} r={size / 2} fill={color} />;
    case 'line': return <line x1="0" y1="0" x2={w} y2={h} stroke={color} strokeWidth="2" />;
    case 'chart': {
      const d = historyPath(reading?.series ?? [], reading?.unit ?? '');
      return d ? <svg width={w} height={h} viewBox="0 0 1000 100" preserveAspectRatio="none">
        <title>График за {minutes} мин</title>
        <path d={d} fill="none" stroke={color} strokeWidth="2" vectorEffect="non-scaling-stroke"
          strokeLinejoin="round" strokeLinecap="round" />
      </svg> : label;
    }
  }
  if (fraction === undefined) return label;
  if (kind === 'ring' || kind === 'arc') {
    const length = kind === 'arc' ? 75 : 100;
    const circle = { r: size * .44, strokeWidth: size * .09, stroke: color, fill: 'none', pathLength: 100 };
    return <g transform={`translate(${w / 2} ${h / 2}) rotate(${kind === 'arc' ? 135 : -90})`}>
      <circle {...circle} opacity=".2" strokeDasharray={length + ' 100'} />
      <circle {...circle} strokeDasharray={fraction * length + ' 100'} />
    </g>;
  }
  if (kind === 'scale') return <g fill={color}>{Array.from({ length: 20 }, (_, i) =>
    <rect key={i} x={i * w / 20} width={w * .038} height={h} opacity={i < fraction * 20 ? 1 : .2} />)}</g>;
  return <g fill={color}><rect width={w} height={h} opacity=".2" />
    {kind === 'bar' ? <rect width={w * fraction} height={h} />
      : <rect width={w} height={h * fraction} y={h * (1 - fraction)} />}</g>;
}

export function WidgetView({ widget, overrides, metrics, monitoring = defaultMonitoring, editing = false }: {
  widget: Widget; overrides?: Overrides; metrics?: Metrics | null; monitoring?: Monitoring;
  editing?: boolean;
}) {
  const host = useRef<HTMLSpanElement>(null);
  const [dimensions, setDimensions] = useState<{ width: number; height: number }>();
  const responsive = widget.mode === 'responsive' && !editing;
  const prefix = useId();
  useLayoutEffect(() => {
    const element = host.current;
    if (!responsive || !element) return;
    function resize(width: number, height: number) {
      setDimensions(previous => previous?.width === width && previous.height === height ? previous : { width, height });
    }
    resize(element.clientWidth, element.clientHeight);
    const observer = new ResizeObserver(entries => {
      const { width, height } = entries[0].contentRect;
      resize(width, height);
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [responsive]);

  const design = useMemo(() => overrides
    ? { ...widget, layers: widget.layers.map(layer => resolveLayer(layer, overrides)) } : widget, [widget, overrides]);
  const viewport = widgetViewport(design, responsive ? dimensions?.width : undefined, responsive ? dimensions?.height : undefined);
  const layers = useMemo(() => layoutWidget(design, viewport.width, viewport.height, metrics, monitoring),
    [design, viewport.width, viewport.height, metrics, monitoring]);
  const originals = new Map(design.layers.map(layer => [layer.id, layer]));
  const children = new Map<string | undefined, { layer: Layer; index: number }[]>();
  layers.forEach((layer, index) => {
    const siblings = children.get(layer.parent) ?? [];
    siblings.push({ layer, index });
    children.set(layer.parent, siblings);
  });

  function render(layer: Layer, index: number): ReactNode {
    const { x, y, w, h, rotation = 0, opacity, radius } = layer;
    const container = isContainer(layer.kind);
    const clip = layer.clip ?? !container;
    const clipId = `${prefix}-layer-${index}`;
    const transform = `translate(${x} ${y})${rotation ? ` rotate(${rotation} ${w / 2} ${h / 2})` : ''}`;
    const fontSize = widgetFontSize(originals.get(layer.id)!);
    return <g key={layer.id} transform={transform} opacity={opacity}
      data-layer-id={editing ? layer.id : undefined} cursor={editing && !layer.locked ? 'move' : undefined}>
      {editing && <rect width={w} height={h} fill="transparent" pointerEvents="all" />}
      {clip && <clipPath id={clipId}><rect width={w} height={h} rx={radius} /></clipPath>}
      <g clipPath={clip ? `url(#${clipId})` : undefined}>
        {layer.background && <rect width={w} height={h} rx={radius} fill={layer.background} />}
        {container ? children.get(layer.id)?.map(child => render(child.layer, child.index))
          : <Shape layer={layer} reading={layerReading(layer, metrics, monitoring)} minutes={monitoring.minutes} fontSize={fontSize} />}
      </g>
    </g>;
  }

  return <span ref={host} style={{ display: 'block', width: '100%', height: '100%', minWidth: 0, minHeight: 0 }}>
    <svg viewBox={`0 0 ${viewport.width} ${viewport.height}`} width="100%" height="100%"
      preserveAspectRatio={viewport.aspect} aria-label={widget.name} style={{ display: 'block', overflow: 'hidden' }}>
      {children.get(undefined)?.map(child => render(child.layer, child.index))}
    </svg>
  </span>;
}
