import type { PointerEvent } from 'react';
import { defaultMonitoring, monitoringRule, type MetricReading, type Metrics, type Monitoring } from './model';
import { historyPath, presentation, resolveLayer, widgetReading, type Layer, type Overrides, type Widget } from './widgets';

function Shape({ layer, reading, minutes }: { layer: Layer; reading?: MetricReading; minutes: number }) {
  const { kind, w, h } = layer;
  const { color, text, fraction } = presentation(layer, reading);
  const size = Math.min(w, h);
  const label = <text x={0} y={h / 2} dominantBaseline="central" fill={color}
    fontSize={layer.font ?? Math.min(h * .78, 24)} fontWeight={kind === 'value' ? 600 : 500}>{text}</text>;
  switch (kind) {
    case 'text': case 'value': return label;
    case 'background': case 'rect': return <rect width={w} height={h} fill={color} />;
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

export function WidgetView({ widget, overrides, metrics, monitoring = defaultMonitoring, selected, onDrag }: {
  widget: Widget; overrides?: Overrides; metrics?: Metrics | null; monitoring?: Monitoring;
  selected?: string; onDrag?: (event: PointerEvent<SVGGElement>, layer: Layer) => void;
}) {
  return <svg viewBox={`0 0 ${widget.width} ${widget.height}`} width="100%" height="100%"
    aria-label={widget.name} style={{ display: 'block', overflow: 'hidden' }}>
    {widget.layers.map(original => {
      const layer = resolveLayer(original, overrides);
      const { x, y, w, h, source } = layer;
      const reading = source && monitoringRule(monitoring, source.split(':')[0]).mode !== 'off'
        ? widgetReading(source, metrics) : undefined;
      return <g key={layer.id} transform={`translate(${x} ${y})`}
        onPointerDown={onDrag && (event => onDrag(event, layer))}>
        <svg width={w} height={h} overflow="hidden">
          <Shape layer={layer} reading={reading} minutes={monitoring.minutes} />
        </svg>
        {onDrag && <rect width={w} height={h} fill="transparent" cursor="move"
          stroke={selected === layer.id ? '#87e9c7' : 'none'} vectorEffect="non-scaling-stroke" strokeWidth="2" />}
      </g>;
    })}
  </svg>;
}
